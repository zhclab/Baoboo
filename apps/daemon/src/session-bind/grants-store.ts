// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { LevelGates } from "../tasks/admission.js";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  applyGrantRevocations,
  GRANT_DOC_VERSION,
  emptyTeamRevocations,
  reconcileFriendLog,
  resolveTeamPermission,
  type FriendStoreView,
  type TaskOrigin,
  type TeamPermissionResult,
  checkGrantSuccessor,
  grantStoreState,
  IdSchema,
  parseSignedGrantDocument,
  planGrantStoreRecovery,
  RevocationEntrySchema,
  SignedRevocationsSchema,
  type ApproverKey,
  type AudienceRow,
  type Grant,
  type OwnerRow,
  type GrantAnchor,
  type GrantDocument,
  type GrantStoreState,
  type RevocationBody,
  type RevocationEntry,
  type SignedGrantDocument,
  type SignedRevocations,
  readmittedEntries,
} from "@baoboo/protocol";
import type { AgentContext } from "../core/agent-context.js";
import type { DeviceKey } from "../core/keys.js";
import { hostContext } from "../core/host-paths.js";
import { anchorRoot } from "./roster-anchor.js";
import { approverPinFor, readApproverPin, writeApproverPin } from "./approver-pin.js";
import { describeApproval } from "./grants-content.js";
import {
  approverKeyId,
  sha256Hex,
  signRevocations,
  verifyGrantSignature,
  verifyRevocations,
} from "./grants-crypto.js";
import {
  fileRecordPlace,
  fsyncDir,
  LOCK_BUSY,
  LOCK_WAIT_OVER,
  openForReentry,
  readTextOrUnreadable,
  tryFileLock,
  type LockWaiter,
  withFileLock,
  withFileLockAsync,
  withoutLockWait,
  writeDurable,
  writeNext,
  type RecordPlace,
} from "./grants-files.js";
import {
  defaultTeamAnchors,
  localComputerId,
  readPending,
  sideCarriesIntent,
  PENDING_FILE,
  sideMark,
  TEAM_AUDIT_WHATS,
  TeamFiles,
  writePending,
  type StopIntent,
  type TeamAnchorPlace,
  type TeamFaultOp,
  type TeamStoreView,
} from "./grants-team-store.js";
export { LOCK_STALE_MS } from "./grants-files.js";

export const GRANT_FILES = {
  doc: "grants.json",
  nextDoc: "grants.next.json",
  log: "revocations.json",
  nextLog: "revocations.next.json",
  anchor: "policy.anchor",
  lock: "grants.lock",
} as const;

export const AnchorRecordSchema = z.strictObject({
  v: z.literal(1),
  ai_id: IdSchema,
  device_id: IdSchema,
  owner_id: IdSchema,
  epoch: z.int().min(1),
  doc_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  rev_seq: z.int().min(0),
  approvers: z
    .array(
      z.strictObject({
        key_id: z.string().regex(/^[0-9a-f]{32}$/),
        public_key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      }),
    )
    .min(1)
    .max(8),
});
export type AnchorRecord = z.infer<typeof AnchorRecordSchema>;

export type AnchorPlace = RecordPlace<AnchorRecord>;

export function fileAnchorPlace(file: string, name = "file"): AnchorPlace {
  return fileRecordPlace(file, AnchorRecordSchema, name);
}

export function defaultGrantAnchors(
  dir: string,
  aiId: string,
  devicePublicKey: string,
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): AnchorPlace[] {
  const out = [fileAnchorPlace(path.join(dir, GRANT_FILES.anchor), "folder")];
  const root = anchorRoot({ ...o, env: o.env ?? hostContext().env });
  if (!root) return out;
  const fp = sha256Hex(Buffer.from(devicePublicKey, "base64url")).slice(0, 16);
  const name = `${aiId.toLowerCase().replace(/[^a-z0-9-]/g, "_")}.${fp}`;
  out.push(fileAnchorPlace(path.join(root, "policy-anchor", name), "state-folder"));
  return out;
}

export interface GrantIdentity {
  ai_id: string;
  device_id: string;
  device_public_key: string;
}

const MIRROR_VIAS: ReadonlySet<string> = new Set(["friend_removed", "grant_request", "person_cut"]);

export interface GrantStoreView {
  state: GrantStoreState;
  reason?: string;
  document?: GrantDocument;
  signed?: SignedGrantDocument;
  sha256?: string;
  log?: SignedRevocations;
  log_seq: number;
  effective?: {
    grants: Grant[];
    stopped: boolean;
    audiences: AudienceRow[];
    owner_rows?: OwnerRow[];
    owner_devices_off?: string[];
  };
  mirrored_exclusions?: string[];
  top?: AnchorRecord;
  floor?: { epoch: number; rev_seq: number };
}

export interface TeamDecisionRequest {
  origin: TaskOrigin;
  team_id: string;
  sender: { ai_id: string; owner_id: string; device_id: string };
  hop: number;
  chain: string[];
  handovers_today: { team_id: string; count: number };
  host_run: "fork" | "headless" | "none";
  team_set: { digest: string; complete: boolean };
  restrictions?: { allowed?: boolean };
}

export type TeamAllowed = Extract<TeamPermissionResult, { ok: true }>;
export type NotThenable = { then?: never };
export type TeamDecision<T> =
  | Extract<TeamPermissionResult, { ok: false }>
  | (TeamAllowed & { act: "none" })
  | (TeamAllowed & { act: "done"; acted: T })
  | (TeamAllowed & { act: "failed"; error: string });

const isThenable = (x: unknown): boolean =>
  (typeof x === "object" || typeof x === "function") &&
  x !== null &&
  typeof (x as { then?: unknown }).then === "function";
const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export type CommitResult = { ok: true; epoch: number } | { ok: false; reason: string };

export type FaultHook = (
  op: "doc" | "log" | "fresh_log" | "stop" | TeamFaultOp,
  step: string,
) => void;

export interface GrantStoreOptions {
  dir: string;
  identity: GrantIdentity;
  anchors?: AnchorPlace[];
  db: Database.Database;
  faults?: FaultHook;
  now?: () => number;
  deviceKey?: DeviceKey;
  keyDir?: string;
  lockWaitMs?: number;
  teamAnchors?: TeamAnchorPlace[];
  computerId?: () => string | undefined;
}

const pinOf = (keys: readonly ApproverKey[]) =>
  keys
    .map((k) => ({ key_id: k.key_id, public_key: k.public_key }))
    .sort((a, b) => (a.key_id < b.key_id ? -1 : a.key_id > b.key_id ? 1 : 0));
const samePins = (a: AnchorRecord["approvers"], b: AnchorRecord["approvers"]): boolean =>
  a.length === b.length &&
  a.every((x, i) => x.key_id === b[i]!.key_id && x.public_key === b[i]!.public_key);

export class GrantStore {
  readonly dir: string;
  private readonly id: GrantIdentity;
  private readonly places: AnchorPlace[];
  private readonly db: Database.Database;
  private readonly faults: FaultHook | undefined;
  private readonly now: () => number;
  private readonly deviceKey: DeviceKey | undefined;
  private readonly keyDir: string | undefined;
  private readonly lockWaitMs: number;
  readonly team: TeamFiles;
  private levelGates: ((projectDir: string | undefined) => LevelGates | undefined) | undefined;

  useLevelGates(fn: (projectDir: string | undefined) => LevelGates | undefined): void {
    this.levelGates = fn;
  }

  idPinsDir(): string {
    return this.keyDir ?? path.dirname(this.dir);
  }

  gatesFor(projectDir: string | undefined): LevelGates | undefined {
    return this.levelGates?.(projectDir);
  }

  private localApprover(): string | "unknown" | undefined {
    if (!this.keyDir) return undefined;
    const pinned = readApproverPin(approverPinFor(this.keyDir));
    if (pinned.state === "pinned") return pinned.publicKey;
    if (pinned.state === "conflict") return "unknown";
    try {
      const pub = fs.readFileSync(path.join(this.keyDir, "approval.pub"), "utf8").trim();
      return /^[A-Za-z0-9_-]{43}$/.test(pub) ? pub : "unknown";
    } catch {
      return fs.existsSync(path.join(this.keyDir, "approval.key")) ? "unknown" : undefined;
    }
  }

  private everCommitted(): boolean {
    try {
      if (!this.ensureAudit()) return true;
      return !!this.db!.prepare("SELECT 1 FROM grant_audit WHERE what = 'document' LIMIT 1").get();
    } catch {
      return true;
    }
  }

  constructor(o: GrantStoreOptions) {
    this.dir = o.dir;
    this.id = {
      ai_id: o.identity.ai_id.toLowerCase(),
      device_id: o.identity.device_id.toLowerCase(),
      device_public_key: o.identity.device_public_key,
    };
    this.places = o.anchors ?? defaultGrantAnchors(o.dir, this.id.ai_id, this.id.device_public_key);
    this.db = o.db;
    this.faults = o.faults;
    this.now = o.now ?? Date.now;
    this.deviceKey =
      o.deviceKey && o.deviceKey.publicKeyB64 === this.id.device_public_key
        ? o.deviceKey
        : undefined;
    this.keyDir = o.keyDir;
    this.lockWaitMs = o.lockWaitMs ?? 10_000;
    this.team = new TeamFiles({
      dir: this.dir,
      identity: this.id,
      places: o.teamAnchors ?? defaultTeamAnchors(o.dir, this.id.ai_id, this.id.device_public_key),
      computerId: o.computerId ?? (() => localComputerId()),
      now: this.now,
      deviceKey: this.deviceKey,
      step: (op, st) => this.faults?.(op, st),
      audit: (what, epoch, rev, detail, meta) => this.audit(what, epoch, rev, detail, meta),
      auditMark: (whats) => this.auditMarkOf(whats),
      history: () => this.history(),
    });
  }

  get identity(): GrantIdentity {
    return this.id;
  }

  private file(name: keyof typeof GRANT_FILES): string {
    return path.join(this.dir, GRANT_FILES[name]);
  }
  private step(op: "doc" | "log" | "fresh_log" | "stop", s: string): void {
    this.faults?.(op, s);
  }

  withLock<T>(f: () => T): T {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    return withFileLock(
      this.file("lock"),
      {
        now: this.now,
        waitMs: this.lockWaitMs,
        busy: "Baoboo is busy saving another change to who can use this AI. Wait a few seconds, then try again.",
      },
      f,
    );
  }

  whenLocked<T>(op: () => T): Promise<T> {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = this.file("lock");
    return withFileLockAsync(
      lock,
      {
        now: this.now,
        waitMs: this.lockWaitMs,
        busy: "Baoboo is busy saving another change to who can use this AI. Wait a few seconds, then try again.",
      },
      () => openForReentry(lock, op),
      () => withoutLockWait(op),
    );
  }
  checkNow<T>(f: () => T, waiter?: LockWaiter): T | "busy" {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = this.file("lock");
    const held = (): T => openForReentry(lock, f);
    const r = tryFileLock(lock, { now: this.now, waitMs: this.lockWaitMs }, held, waiter);
    if (r === LOCK_BUSY) return "busy";
    if (r === LOCK_WAIT_OVER) return withoutLockWait(f);
    return r;
  }

  private anchors(): {
    records: AnchorRecord[];
    top?: AnchorRecord;
    disagree: boolean;
    unreadable: boolean;
  } {
    const read = this.places.map((p) => ({ p, r: p.read() }));
    const records = read.map((x) => x.r).filter((r): r is AnchorRecord => !!r);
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
        !samePins(r.approvers, t0.approvers),
    );
    const topRev = Math.max(...records.map((r) => r.rev_seq));
    return { records, top: { ...t0, rev_seq: topRev }, disagree, unreadable };
  }

  private auditMark(): { epoch: number; rev_seq: number } {
    try {
      if (!this.ensureAudit()) return { epoch: 0, rev_seq: 0 };
      const r = this.db!.prepare(
        `SELECT COALESCE(MAX(epoch), 0) AS e, COALESCE(MAX(rev_seq), 0) AS r FROM grant_audit WHERE what NOT IN (${TEAM_AUDIT_WHATS.map(() => "?").join(", ")})`,
      ).get(...TEAM_AUDIT_WHATS) as { e: number; r: number };
      return { epoch: r.e, rev_seq: r.r };
    } catch {
      return { epoch: 0, rev_seq: 0 };
    }
  }

  private mirroredExclusions(rows: readonly AudienceRow[], seq: number): string[] {
    const out = new Set(rows.flatMap((r) => r.excluded.map((p) => p.actor_id.toLowerCase())));
    if (out.size === 0) return [];
    const mirrored = new Set<string>();
    const own = new Set<string>();
    const seen = new Set<number>();
    for (const h of this.revocationHistory()) {
      seen.add(h.rev_seq);
      const e = (h.detail as { entry?: { kind?: string; actor_id?: string } } | null)?.entry;
      if (!e) return [];
      if (e.kind !== "audience_exclude" || !e.actor_id) continue;
      const via = h.meta.via;
      (typeof via === "string" && MIRROR_VIAS.has(via) ? mirrored : own).add(
        e.actor_id.toLowerCase(),
      );
    }
    for (let i = 1; i <= seq; i++) if (!seen.has(i)) return [];
    return [...out].filter((id) => mirrored.has(id) && !own.has(id));
  }

  private revocationHistory(): ReturnType<GrantStore["history"]> {
    try {
      return this.history().filter((h) => h.what === "revocation");
    } catch {
      return [];
    }
  }

  private auditMarkOf(whats: readonly string[]): { epoch: number; rev_seq: number; any: boolean } {
    try {
      if (whats.length === 0) return { epoch: 0, rev_seq: 0, any: false };
      if (!this.ensureAudit())
        return { epoch: Number.MAX_SAFE_INTEGER, rev_seq: Number.MAX_SAFE_INTEGER, any: true };
      const q = whats.map(() => "?").join(", ");
      const r = this.db!.prepare(
        `SELECT COALESCE(MAX(epoch), 0) AS e, COALESCE(MAX(rev_seq), 0) AS r FROM grant_audit WHERE what IN (${q})`,
      ).get(...whats) as { e: number; r: number };
      const any = !!this.db!.prepare("SELECT 1 FROM grant_audit WHERE what = ? LIMIT 1").get(
        whats[0],
      );
      return { epoch: r.e, rev_seq: r.r, any };
    } catch {
      return { epoch: Number.MAX_SAFE_INTEGER, rev_seq: Number.MAX_SAFE_INTEGER, any: true };
    }
  }

  private verifyDoc(
    text: string,
    top: AnchorRecord | undefined,
  ):
    | { ok: true; signed: SignedGrantDocument; document: GrantDocument; sha256: string }
    | { ok: false; reason: string } {
    const p = parseSignedGrantDocument(text);
    if (!p.ok) return { ok: false, reason: `document_${p.reason}` };
    const d = p.document;
    if (d.ai_id !== this.id.ai_id || d.device_id !== this.id.device_id)
      return { ok: false, reason: "document_for_another_installation" };
    if (!top) return { ok: false, reason: "no_anchor" };
    if (d.owner_id !== top.owner_id) return { ok: false, reason: "document_owner_changed" };
    if (!samePins(pinOf(d.approvers), top.approvers))
      return { ok: false, reason: "approver_keys_changed" };
    const key = d.approvers.find((k) => k.key_id === p.signature.key_id);
    if (!key || key.alg !== p.signature.alg) return { ok: false, reason: "unknown_signer" };
    if (!verifyGrantSignature(key, p.canonical, p.signature.sig))
      return { ok: false, reason: "bad_signature" };
    return {
      ok: true,
      signed: { doc: p.canonical, sig: p.signature },
      document: d,
      sha256: sha256Hex(p.canonical),
    };
  }

  private verifyLog(text: string): { ok: true; log: SignedRevocations } | { ok: false } {
    try {
      const p = SignedRevocationsSchema.safeParse(JSON.parse(text));
      if (!p.success) return { ok: false };
      const b = p.data.body;
      if (b.ai_id !== this.id.ai_id || b.device_id !== this.id.device_id) return { ok: false };
      if (!verifyRevocations(this.id.device_public_key, b, p.data.sig)) return { ok: false };
      return { ok: true, log: p.data };
    } catch {
      return { ok: false };
    }
  }

  private readText(name: keyof typeof GRANT_FILES): string | undefined {
    return readTextOrUnreadable(this.file(name));
  }

  read(): GrantStoreView {
    try {
      const v = this.holdForPendingStop(this.readInner());
      if (v.state === "ok") return v;
      const w = this.auditMark();
      const recs = this.anchors().records;
      const floor = {
        epoch: Math.max(w.epoch, ...recs.map((x) => x.epoch)),
        rev_seq: Math.max(w.rev_seq, ...recs.map((x) => x.rev_seq)),
      };
      return {
        ...v,
        floor,
        ...(v.top
          ? {
              top: {
                ...v.top,
                epoch: Math.max(v.top.epoch, floor.epoch),
                rev_seq: Math.max(v.top.rev_seq, floor.rev_seq),
              },
            }
          : {}),
      };
    } catch {
      return { state: "damaged", reason: "unreadable", log_seq: 0 };
    }
  }

  private readInner(): GrantStoreView {
    const a = this.anchors();
    const docText = this.readText("doc");
    const logText = this.readText("log");
    const damaged = (reason: string): GrantStoreView => ({
      state: "damaged",
      reason,
      log_seq: 0,
      ...(a.top && !a.disagree ? { top: a.top } : {}),
    });
    if (a.disagree) return damaged("anchors_disagree");
    if (a.unreadable) return { ...damaged("anchor_unreadable"), state: "rolled_back" };
    if (a.top && (a.top.ai_id !== this.id.ai_id || a.top.device_id !== this.id.device_id))
      return damaged("anchor_for_another_installation");
    let doc: { signed: SignedGrantDocument; document: GrantDocument; sha256: string } | undefined;
    if (docText !== undefined) {
      if (!a.top) return damaged("no_anchor");
      const v = this.verifyDoc(docText, a.top);
      if (!v.ok) return damaged(v.reason);
      doc = v;
    }
    let log: SignedRevocations | undefined;
    if (logText !== undefined) {
      const v = this.verifyLog(logText);
      if (!v.ok) return damaged("revocation_invalid");
      log = v.log;
    }
    const log_seq = log?.body.seq ?? 0;
    const anchors: GrantAnchor[] = a.records.map((r) => ({
      epoch: r.epoch,
      doc_sha256: r.doc_sha256,
      rev_seq: r.rev_seq,
    }));
    const state = grantStoreState({
      doc: doc ? { epoch: doc.document.epoch, sha256: doc.sha256 } : undefined,
      log_seq,
      anchors,
    });
    const base: GrantStoreView = {
      state,
      log_seq,
      ...(a.top ? { top: a.top } : {}),
      ...(doc ? { document: doc.document, signed: doc.signed, sha256: doc.sha256 } : {}),
      ...(log ? { log } : {}),
    };
    if (state === "missing" && this.everCommitted())
      return { ...base, state: "rolled_back", reason: "store_removed" };
    if (state === "ok" && doc) {
      const w = this.auditMark();
      if (w.epoch > doc.document.epoch)
        return { ...base, state: "rolled_back", reason: "document_behind_audit" };
      if (w.rev_seq > log_seq) return { ...base, state: "rolled_back", reason: "log_behind_audit" };
    }
    if (state !== "ok") return { ...base, reason: state };
    const eff = log
      ? applyGrantRevocations(doc!.document, log.body)
      : {
          ok: true as const,
          grants: doc!.document.grants,
          audiences: doc!.document.audiences ?? [],
          owner_rows: doc!.document.owner_rows ?? [],
          owner_devices_off: [] as string[],
          stopped: false,
          seq: 0,
        };
    if (!eff.ok) return { ...base, state: "damaged", reason: eff.reason };
    if (!log && doc!.document.folded_rev_seq > 0)
      return { ...base, state: "rolled_back", reason: "log_missing" };
    const mirrored = this.mirroredExclusions(
      eff.audiences,
      Math.max(log_seq, doc!.document.folded_rev_seq),
    );
    return {
      ...base,
      ...(mirrored.length > 0 ? { mirrored_exclusions: mirrored } : {}),
      effective: {
        grants: eff.grants,
        stopped: eff.stopped,
        audiences: eff.audiences,
        owner_rows: eff.owner_rows,
        owner_devices_off: eff.owner_devices_off,
      },
    };
  }

  open(): GrantStoreView {
    if (!fs.existsSync(this.dir)) return this.read();
    return this.withLock(() => {
      const a = this.anchors();
      const top = a.disagree ? undefined : a.top;
      const docText = this.readText("doc");
      const nextText = this.readText("nextDoc");
      const logText = this.readText("log");
      const nextLogText = this.readText("nextLog");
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
      const extendsCurrent = (n: SignedRevocations): boolean => {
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
        fsyncDir(this.dir);
        did.push("finalized_document");
      } else if (plan.discard_next_doc) {
        fs.rmSync(this.file("nextDoc"), { force: true });
        did.push("discarded_document");
      }
      if (plan.finalize_log && nxtLog?.ok && top) {
        const seq = nxtLog.log.body.seq;
        if (this.raiseAll({ ...top, rev_seq: Math.max(top.rev_seq, seq) })) {
          fs.renameSync(this.file("nextLog"), this.file("log"));
          fsyncDir(this.dir);
          did.push("finalized_log");
        }
      } else if (plan.discard_next_log || (plan.finalize_log && !top)) {
        fs.rmSync(this.file("nextLog"), { force: true });
        did.push("discarded_log");
      }
      {
        const w = this.read();
        if (
          w.state === "rolled_back" &&
          w.document &&
          w.top &&
          this.deviceKey &&
          !fs.existsSync(this.file("log")) &&
          this.emptyLogIsSafe(w.document.folded_rev_seq) &&
          w.top.epoch === w.document.epoch &&
          w.top.doc_sha256 === w.sha256 &&
          w.top.rev_seq === w.document.folded_rev_seq
        ) {
          const body: RevocationBody = {
            v: 1,
            ai_id: this.id.ai_id,
            device_id: this.id.device_id,
            seq: w.document.folded_rev_seq,
            entries: [],
          };
          writeDurable(
            this.file("log"),
            JSON.stringify({ body, sig: signRevocations(this.deviceKey, body) }) + "\n",
          );
          did.push("wrote_empty_log");
        }
      }
      const v = this.read();
      if (v.state === "ok" && v.top && v.sha256 && v.document) {
        this.raiseAll({
          ...v.top,
          epoch: v.document.epoch,
          doc_sha256: v.sha256,
          rev_seq: Math.max(v.top.rev_seq, v.log_seq),
        });
      }
      if (did.length)
        this.audit("recovery", v.document?.epoch ?? 0, v.log_seq, { did, state: v.state }, {});
      this.team.recover();
      this.replayPendingStop();
      return this.read();
    });
  }

  private emptyLogIsSafe(folded: number): boolean {
    const a = this.anchors();
    return (
      !a.unreadable &&
      a.records.length === this.places.length &&
      a.records.every((r) => r.rev_seq <= folded) &&
      this.auditMark().rev_seq <= folded
    );
  }

  private raiseAll(r: AnchorRecord): boolean {
    let ok = true;
    for (const p of this.places) ok = p.write(r) && ok;
    return ok;
  }

  commitDocument(
    signed: SignedGrantDocument,
    mode: "successor" | "fresh",
    o: { deviceKey: DeviceKey; meta?: Record<string, unknown> },
  ): CommitResult {
    const meta = o.meta ?? {};
    if (o.deviceKey.publicKeyB64 !== this.id.device_public_key)
      return { ok: false, reason: "not_this_device" };
    return this.withLock(() => {
      this.replayPendingStop();
      const cur = this.read();
      const p = parseSignedGrantDocument(signed);
      if (!p.ok) return { ok: false, reason: `document_${p.reason}` };
      const next = p.document;
      if (next.ai_id !== this.id.ai_id || next.device_id !== this.id.device_id)
        return { ok: false, reason: "document_for_another_installation" };
      if (next.grants.some((g) => g.tool_network))
        return { ok: false, reason: "tool_network_not_offered" };
      const a = this.anchors();
      if (a.disagree && mode === "successor") return { ok: false, reason: "anchors_disagree" };
      let revSeq: number;
      if (mode === "successor") {
        if (cur.state !== "ok" || !cur.document || !cur.effective || !cur.top)
          return { ok: false, reason: `store_${cur.state}` };
        const prev = cur.document;
        if (next.start_over) return { ok: false, reason: "start_over_in_successor" };
        const v = checkGrantSuccessor(prev, next);
        if (v.length) return { ok: false, reason: `successor_${v[0]}` };
        if (!samePins(pinOf(prev.approvers), pinOf(next.approvers)))
          return { ok: false, reason: "approver_rotation_not_offered" };
        const key = prev.approvers.find((k) => k.key_id === p.signature.key_id);
        if (!key || !verifyGrantSignature(key, p.canonical, p.signature.sig))
          return { ok: false, reason: "bad_signature" };
        if (next.folded_rev_seq !== Math.max(cur.log_seq, prev.folded_rev_seq))
          return { ok: false, reason: "log_not_folded" };
        const fold = checkFold(prev, cur.log?.body, cur.effective, next);
        if (fold) return { ok: false, reason: fold };
        const used = this.usedGrantIds();
        const before = new Set(prev.grants.map((g) => g.grant_id));
        if (next.grants.some((g) => !before.has(g.grant_id) && used.has(g.grant_id)))
          return { ok: false, reason: "grant_id_reused" };
        const card = describeApproval(prev as never, next as never, {});
        if (!card.ok) return { ok: false, reason: `not_one_window_${card.reason}` };
        revSeq = Math.max(cur.top.rev_seq, cur.log_seq, next.folded_rev_seq);
      } else {
        if (cur.state === "ok") return { ok: false, reason: "store_ok_use_successor" };
        const w = this.auditMark();
        const topEpoch = Math.max(w.epoch, ...a.records.map((r) => r.epoch));
        const topRev = Math.max(w.rev_seq, ...a.records.map((r) => r.rev_seq));
        if (next.epoch !== topEpoch + 1) return { ok: false, reason: "fresh_epoch" };
        if (next.share_epoch !== next.epoch) return { ok: false, reason: "fresh_share_epoch" };
        if (next.folded_rev_seq !== topRev) return { ok: false, reason: "fresh_folded_rev_seq" };
        if (next.approvers.length !== 1) return { ok: false, reason: "fresh_approvers" };
        const k = next.approvers[0]!;
        if (k.key_id !== approverKeyId(k.public_key) || k.added_epoch !== next.epoch)
          return { ok: false, reason: "fresh_approvers" };
        if (
          k.key_id !== p.signature.key_id ||
          !verifyGrantSignature(k, p.canonical, p.signature.sig)
        )
          return { ok: false, reason: "bad_signature" };
        if (
          next.grants.some((g) => g.rev !== 1 || g.issued_epoch !== next.epoch || g.level !== "ask")
        )
          return { ok: false, reason: "fresh_grants_not_new_at_ask" };
        if (!a.disagree && a.top && a.top.owner_id !== next.owner_id)
          return { ok: false, reason: "owner_changed" };
        const local = this.localApprover();
        if (local === "unknown") return { ok: false, reason: "approver_key_unknown" };
        if (local && local !== k.public_key)
          return { ok: false, reason: "not_the_local_approval_key" };
        if (next.start_over && !local) return { ok: false, reason: "start_over_without_key" };
        if (
          local &&
          !next.start_over &&
          (this.everCommitted() || a.records.length > 0 || topEpoch > 0)
        )
          return { ok: false, reason: "start_over_required" };
        if (local && !writeApproverPin(approverPinFor(this.keyDir!), local))
          return { ok: false, reason: "approver_key_unknown" };
        const shown: Partial<GrantDocument> = { ...next };
        delete shown.approvers;
        const card = describeApproval(null, shown as never, {});
        if (!card.ok) return { ok: false, reason: `not_one_window_${card.reason}` };
        const old = new Set([
          ...(cur.document?.grants ?? []).map((g) => g.grant_id),
          ...this.usedGrantIds(),
        ]);
        if (next.grants.some((g) => old.has(g.grant_id)))
          return { ok: false, reason: "grant_id_reused" };
        revSeq = topRev;
      }
      const sha = sha256Hex(p.canonical);
      const text = JSON.stringify({ doc: p.canonical, sig: p.signature }) + "\n";
      const nextFile = this.file("nextDoc");
      writeNext(nextFile, text);
      this.step("doc", "write_and_fsync_grants_next_json");
      const rec: AnchorRecord = {
        v: 1,
        ai_id: this.id.ai_id,
        device_id: this.id.device_id,
        owner_id: next.owner_id,
        epoch: next.epoch,
        doc_sha256: sha,
        rev_seq: revSeq,
        approvers: pinOf(next.approvers),
      };
      if (!this.raiseAll(rec)) return { ok: false, reason: "anchor_write_failed" };
      this.step("doc", "raise_every_anchor_to_epoch_and_hash");
      fs.renameSync(nextFile, this.file("doc"));
      this.step("doc", "rename_grants_next_json_to_grants_json");
      fsyncDir(this.dir);
      this.step("doc", "fsync_directory");
      if (mode === "fresh") {
        const body: RevocationBody = {
          v: 1,
          ai_id: this.id.ai_id,
          device_id: this.id.device_id,
          seq: revSeq,
          entries: [],
        };
        writeDurable(
          this.file("log"),
          JSON.stringify({ body, sig: signRevocations(o.deviceKey, body) }) + "\n",
        );
        this.step("fresh_log", "write_empty_log");
      }
      this.audit("document", next.epoch, revSeq, summarize(cur.document, next, mode), meta);
      this.replayPendingStop();
      return { ok: true, epoch: next.epoch };
    });
  }

  narrow(
    key: DeviceKey,
    entry:
      | { kind: "revoke"; grant_id: string }
      | { kind: "stop" }
      | { kind: "audience_off"; audience_id: string }
      | { kind: "audience_exclude"; actor_id: string; baoboo_id: string }
      | { kind: "audience_readmit"; actor_id: string; exclude_seq: number }
      | { kind: "grant_readmit"; grant_id: string; revoke_seq: number }
      | { kind: "owner_device_off"; key_id: string }
      | {
          kind: "lower";
          grant_id: string;
          level?: Grant["level"];
          budget?: Grant["budget"];
          tool_network?: false;
          expires_at?: string;
        },
    meta: Record<string, unknown> = {},
  ): CommitResult {
    if (key.publicKeyB64 !== this.id.device_public_key)
      return { ok: false, reason: "not_this_device" };
    if (entry.kind === "stop") return this.stop(key, meta);
    return this.withLock(() => {
      this.replayPendingStop();
      if (entry.kind === "revoke") {
        const cur = this.read();
        const g = cur.document?.grants.find((x) => x.grant_id === entry.grant_id);
        if (g && cur.document?.v === GRANT_DOC_VERSION) {
          const r = this.narrowFriend(
            key,
            { kind: "audience_exclude", actor_id: g.grantee, baoboo_id: g.grantee_baoboo_id },
            meta,
          );
          if (!r.ok) return r;
        }
      }
      return this.narrowFriend(key, entry, meta);
    });
  }

  private narrowFriend(
    key: DeviceKey,
    entry: Parameters<GrantStore["narrow"]>[1],
    meta: Record<string, unknown>,
  ): CommitResult {
    {
      const cur = this.read();
      if (cur.state !== "ok" || !cur.document || !cur.top)
        return { ok: false, reason: `store_${cur.state}` };
      const doc = cur.document;
      const base = Math.max(cur.log_seq, doc.folded_rev_seq);
      const kept = (cur.log?.body.entries ?? []).filter((e) => e.seq > doc.folded_rev_seq);
      const e = RevocationEntrySchema.safeParse({
        ...entry,
        seq: base + 1,
        at: new Date(this.now()).toISOString(),
      });
      if (!e.success) return { ok: false, reason: "revocation_invalid" };
      const body: RevocationBody = {
        v: 1,
        ai_id: this.id.ai_id,
        device_id: this.id.device_id,
        seq: base + 1,
        entries: [...kept, e.data as RevocationEntry],
      };
      const applied = applyGrantRevocations(doc, body);
      if (!applied.ok) return { ok: false, reason: applied.reason };
      const signed: SignedRevocations = { body, sig: signRevocations(key, body) };
      const nextFile = this.file("nextLog");
      writeNext(nextFile, JSON.stringify(signed) + "\n");
      this.step("log", "write_and_fsync_revocations_next_json");
      if (!this.raiseAll({ ...cur.top, rev_seq: Math.max(cur.top.rev_seq, body.seq) }))
        return { ok: false, reason: "anchor_write_failed" };
      this.step("log", "raise_every_anchor_rev_seq");
      fs.renameSync(nextFile, this.file("log"));
      this.step("log", "rename_revocations_next_json_to_revocations_json");
      fsyncDir(this.dir);
      this.step("log", "fsync_directory");
      this.audit("revocation", doc.epoch, body.seq, { entry: e.data }, meta);
      return { ok: true, epoch: doc.epoch };
    }
  }

  stopWithOwnKey(meta: Record<string, unknown> = {}): CommitResult {
    if (!this.deviceKey) return { ok: false, reason: "no_device_key" };
    return this.stop(this.deviceKey, meta);
  }

  stop(key: DeviceKey, meta: Record<string, unknown> = {}): CommitResult {
    if (key.publicKeyB64 !== this.id.device_public_key)
      return { ok: false, reason: "not_this_device" };
    return this.withLock(() => this.stopUnlocked(key, meta));
  }

  private stopUnlocked(key: DeviceKey, meta: Record<string, unknown>): CommitResult {
    this.recordStopIntent();
    this.step("stop", "record_intent_in_pending_revokes_json");
    if (this.team.read().state === "ok")
      this.team.narrow(key, { kind: "stop" }, { ...meta, via: "stop" });
    this.step("stop", "append_stop_to_team_revocations_json");
    const f = this.readInner();
    const r: CommitResult =
      f.state === "ok"
        ? this.narrowFriend(key, { kind: "stop" }, meta)
        : { ok: false, reason: `store_${f.state}` };
    this.step("stop", "append_stop_to_revocations_json");
    this.carryPendingStop(key, meta);
    return r;
  }

  private recordStopIntent(): void {
    const have = readPending(this.dir, this.id);
    const intent: StopIntent = {
      id: sha256Hex(`${this.now()} ${process.pid} ${Math.random()}`).slice(0, 32),
      at: new Date(this.now()).toISOString(),
      audit_id: this.auditMaxId(),
      friend: sideMark(this.read()),
      team: sideMark(this.team.read()),
    };
    const intents = have && have !== "unreadable" ? [...have.intents, intent] : [intent];
    writePending(this.dir, { v: 1, ai_id: this.id.ai_id, device_id: this.id.device_id, intents });
  }

  private carries(
    v: Parameters<typeof sideCarriesIntent>[0],
    i: StopIntent,
    side: "friend" | "team",
  ): boolean {
    const what = side === "friend" ? "document" : "team_document";
    return sideCarriesIntent(v, i, side, (epoch, auditId) =>
      this.committedAfter(what, epoch, auditId),
    );
  }

  private carryPendingStop(key: DeviceKey, meta: Record<string, unknown>): void {
    const p = readPending(this.dir, this.id);
    if (p === undefined) return;
    if (p === "unreadable") {
      this.stopUnlocked(key, { ...meta, via: "stop_intent_unreadable" });
      return;
    }
    const t = this.team.read();
    if (t.state === "ok" && p.intents.some((i) => !this.carries(t, i, "team")))
      this.team.narrow(key, { kind: "stop" }, { ...meta, via: "stop_replay" });
    const f = this.readInner();
    if (f.state === "ok" && p.intents.some((i) => !this.carries(f, i, "friend")))
      this.narrowFriend(key, { kind: "stop" }, { ...meta, via: "stop_replay" });
    const t2 = this.team.read();
    const f2 = this.readInner();
    const left = p.intents.filter(
      (i) => !this.carries(t2, i, "team") || !this.carries(f2, i, "friend"),
    );
    if (left.length === p.intents.length) return;
    if (left.length) writePending(this.dir, { ...p, intents: left });
    else {
      fs.rmSync(path.join(this.dir, PENDING_FILE), { force: true });
      fsyncDir(this.dir);
    }
    this.step("stop", "clear_intent_in_pending_revokes_json");
  }

  private replayPendingStop(): void {
    if (!this.deviceKey) return;
    if (readPending(this.dir, this.id) === undefined) return;
    this.carryPendingStop(this.deviceKey, { via: "stop_replay" });
  }

  private stopPending(
    side: "friend" | "team",
    v: Parameters<typeof sideCarriesIntent>[0],
  ): boolean {
    const p = readPending(this.dir, this.id);
    if (p === undefined) return false;
    if (p === "unreadable") return true;
    return p.intents.some((i) => !this.carries(v, i, side));
  }

  private holdForPendingStop(v: GrantStoreView): GrantStoreView {
    if (v.state !== "ok" || !v.effective || !this.stopPending("friend", v)) return v;
    return {
      ...v,
      reason: "stop_pending",
      effective: { grants: [], stopped: true, audiences: [] },
    };
  }

  readTeam(): TeamStoreView {
    return this.team.read();
  }

  commitTeamDocument(
    signed: SignedGrantDocument,
    mode: "successor" | "fresh",
    o: { deviceKey: DeviceKey; meta?: Record<string, unknown> },
  ): CommitResult {
    return this.withLock(() => {
      this.replayPendingStop();
      this.reconcileWithFriends();
      const f = this.read();
      if (f.reason === "stop_pending") return { ok: false, reason: "stop_pending" };
      const r = this.team.commit(
        signed,
        mode,
        {
          state: f.state,
          owner_id: f.document?.owner_id,
          approvers: f.document?.approvers,
          log_seq: f.log_seq,
          folded_rev_seq: f.document?.folded_rev_seq ?? 0,
          used_grant_ids: this.usedGrantIds(),
        },
        o,
      );
      if (r.ok) this.replayPendingStop();
      return r;
    });
  }

  narrowTeam(
    key: DeviceKey,
    entry: Parameters<TeamFiles["narrow"]>[1],
    meta: Record<string, unknown> = {},
  ): CommitResult {
    if (entry.kind === "stop") return this.stop(key, meta);
    return this.withLock(() => {
      this.replayPendingStop();
      const r = this.team.narrow(key, entry, meta);
      return r.ok ? { ok: true, epoch: this.team.read().document?.epoch ?? 0 } : r;
    });
  }

  friendView(v: GrantStoreView = this.read()): FriendStoreView {
    const folded = v.document?.folded_rev_seq ?? 0;
    return {
      store_state: v.state,
      ai_id: this.id.ai_id,
      device_id: this.id.device_id,
      folded_rev_seq: folded,
      log: v.log?.body ?? {
        v: 1,
        ai_id: this.id.ai_id,
        device_id: this.id.device_id,
        seq: folded,
        entries: [],
      },
    };
  }

  private reconcileWithFriends(): void {
    const t = this.team.read();
    if (t.state !== "ok" || t.friend_mark === undefined || !this.deviceKey) return;
    const f = this.readInner();
    if (f.state !== "ok") return;
    const view = this.friendView(f);
    const r = reconcileFriendLog({ self: this.id, friend: view, friend_mark: t.friend_mark });
    if (!r.ok) return;
    if (r.append_stop) {
      const lastStop = view.log.entries
        .filter((e) => e.kind === "stop" && e.seq > t.friend_mark!)
        .map((e) => Date.parse(e.at))
        .reduce((a, b) => Math.max(a, b), 0);
      const teamHas = (t.log?.body.entries ?? []).some(
        (e) =>
          e.kind === "stop" &&
          e.seq > (t.document?.folded_rev_seq ?? 0) &&
          Date.parse(e.at) >= lastStop,
      );
      if (!teamHas) {
        const w = this.team.narrow(this.deviceKey, { kind: "stop" }, { via: "friend_stop" });
        if (!w.ok) return;
      }
      this.step("stop", "team_log_carries_friend_stop");
    }
    if (r.new_mark > t.friend_mark) this.team.raiseFriendMark(r.new_mark);
  }

  decideTeam<T = undefined>(
    req: TeamDecisionRequest,
    act?: (r: TeamAllowed) => T & NotThenable,
  ): TeamDecision<T> {
    let decided: TeamAllowed | undefined;
    try {
      return this.withLock((): TeamDecision<T> => {
        this.replayPendingStop();
        this.reconcileWithFriends();
        const t = this.team.read();
        if (t.state !== "ok" || !t.document || t.friend_mark === undefined)
          return {
            ok: false,
            reason: t.reason === "not_own_document" ? "not_own_document" : "team_store_unavailable",
          };
        if (this.stopPending("team", t)) return { ok: false, reason: "team_stopped" };
        const computer = this.team.computerId();
        if (!computer) return { ok: false, reason: "team_store_unavailable" };
        const r = resolveTeamPermission({
          ...req,
          now: new Date(this.now()).toISOString(),
          self: { ai_id: this.id.ai_id, device_id: this.id.device_id },
          document: t.document,
          revocations: t.log?.body ?? emptyTeamRevocations(t.document),
          store_state: t.state,
          friend_mark: t.friend_mark,
          friend: this.friendView(this.readInner()),
          local: { computer_id: computer },
        });
        if (!r.ok) return r;
        if (!act) return { ...r, act: "none" };
        decided = r;
        let out: T;
        try {
          out = openForReentry(this.file("lock"), () => act(r));
        } catch (e) {
          return { ...r, act: "failed", error: errorText(e) };
        }
        if (isThenable(out)) {
          void Promise.resolve(out).catch(() => undefined);
          return { ...r, act: "failed", error: "act_not_synchronous" };
        }
        return { ...r, act: "done", acted: out };
      });
    } catch (e) {
      if (decided) return { ...decided, act: "failed", error: errorText(e) };
      return { ok: false, reason: "team_store_unavailable" };
    }
  }

  private ensureAudit(): boolean {
    if (!this.db) return false;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS grant_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, what TEXT NOT NULL, epoch INTEGER NOT NULL, rev_seq INTEGER NOT NULL,
        detail TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}'
      );
      CREATE TRIGGER IF NOT EXISTS grant_audit_no_update BEFORE UPDATE ON grant_audit BEGIN SELECT RAISE(ABORT, 'grant_audit is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS grant_audit_no_delete BEFORE DELETE ON grant_audit BEGIN SELECT RAISE(ABORT, 'grant_audit is append-only'); END;
    `);
    return true;
  }

  private audit(
    what: string,
    epoch: number,
    revSeq: number,
    detail: unknown,
    meta: Record<string, unknown>,
  ): void {
    try {
      if (!this.ensureAudit()) return;
      this.db!.prepare(
        "INSERT INTO grant_audit (at, what, epoch, rev_seq, detail, meta) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(
        new Date(this.now()).toISOString(),
        what,
        epoch,
        revSeq,
        JSON.stringify(detail),
        JSON.stringify(meta),
      );
    } catch {
    }
  }

  history(): Array<{
    id: number;
    at: string;
    what: string;
    epoch: number;
    rev_seq: number;
    detail: unknown;
    meta: Record<string, unknown>;
  }> {
    if (!this.ensureAudit()) return [];
    const rows = this.db!.prepare("SELECT * FROM grant_audit ORDER BY id").all() as Array<
      Record<string, string | number>
    >;
    const j = (s: unknown): unknown => {
      try {
        return JSON.parse(String(s));
      } catch {
        return {};
      }
    };
    return rows.map((r) => ({
      id: Number(r.id),
      at: String(r.at),
      what: String(r.what),
      epoch: Number(r.epoch),
      rev_seq: Number(r.rev_seq),
      detail: j(r.detail),
      meta: (j(r.meta) ?? {}) as Record<string, unknown>,
    }));
  }

  usedGrantIds(): Set<string> {
    const out = new Set<string>();
    for (const r of this.history()) {
      const d = r.detail as { grant_ids?: unknown; team_grant_ids?: unknown };
      if (Array.isArray(d?.grant_ids)) for (const x of d.grant_ids) out.add(String(x));
      if (Array.isArray(d?.team_grant_ids)) for (const x of d.team_grant_ids) out.add(String(x));
    }
    return out;
  }

  private auditMaxId(): number {
    try {
      if (!this.ensureAudit()) return 0;
      return (
        this.db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM grant_audit").get() as { m: number }
      ).m;
    } catch {
      return Number.MAX_SAFE_INTEGER;
    }
  }

  private committedAfter(
    what: "document" | "team_document",
    epoch: number,
    auditId: number,
  ): boolean {
    try {
      if (!this.ensureAudit()) return false;
      return !!this.db
        .prepare("SELECT 1 FROM grant_audit WHERE what = ? AND epoch = ? AND id > ? LIMIT 1")
        .get(what, epoch, auditId);
    } catch {
      return false;
    }
  }
}

function checkFold(
  prev: GrantDocument,
  log: RevocationBody | undefined,
  effective: { grants: Grant[]; stopped: boolean; audiences: AudienceRow[] },
  next: GrantDocument,
): string | undefined {
  const entries = (log?.entries ?? []).filter((e) => e.seq > prev.folded_rev_seq);
  if (entries.length === 0) return undefined;
  const nextById = new Map(next.grants.map((g) => [g.grant_id, g]));
  const nextAudiences = new Map((next.audiences ?? []).map((r) => [r.audience_id, r]));
  const eff = new Map(effective.grants.map((g) => [g.grant_id, g]));
  if (entries.some((e) => e.kind === "stop")) {
    if (prev.grants.some((g) => nextById.has(g.grant_id))) return "fold_stopped_grant_back";
    if ((prev.audiences ?? []).some((r) => nextAudiences.has(r.audience_id)))
      return "fold_stopped_audience_back";
    if (next.share_epoch !== next.epoch) return "fold_stop_needs_new_sharing";
  }
  const readmitted = readmittedEntries(entries) ?? new Set<number>();
  for (const e of entries) {
    if (e.kind === "audience_off" && nextAudiences.has(e.audience_id))
      return "fold_stopped_audience_back";
    if (e.kind !== "audience_exclude" || readmitted.has(e.seq)) continue;
    for (const r of prev.audiences ?? []) {
      const n = nextAudiences.get(r.audience_id);
      if (n && !n.excluded.some((p) => p.actor_id === e.actor_id))
        return "fold_excluded_person_back";
    }
  }
  for (const e of entries) {
    if (e.kind === "revoke" && !readmitted.has(e.seq) && nextById.has(e.grant_id))
      return "fold_revoked_grant_back";
  }
  for (const e of entries) {
    if (e.kind !== "lower") continue;
    const n = nextById.get(e.grant_id);
    const g = eff.get(e.grant_id);
    if (!n) continue;
    if (!g) return "fold_revoked_grant_back";
    const lv = { ask: 0, sandbox: 1, codrive: 2 } as const;
    const bv = { light: 0, standard: 1, heavy: 2 } as const;
    if (
      lv[n.level] > lv[g.level] ||
      bv[n.budget] > bv[g.budget] ||
      (n.tool_network && !g.tool_network)
    )
      return "fold_lowered_grant_widened";
    if (g.expires_at && (!n.expires_at || Date.parse(n.expires_at) > Date.parse(g.expires_at)))
      return "fold_lowered_grant_widened";
  }
  return undefined;
}

function summarize(prev: GrantDocument | undefined, next: GrantDocument, mode: string) {
  const before = new Map((prev?.grants ?? []).map((g) => [g.grant_id, g]));
  return {
    mode,
    grant_ids: next.grants.map((g) => g.grant_id),
    added: next.grants
      .filter((g) => !before.has(g.grant_id))
      .map((g) => ({ grantee: g.grantee, level: g.level })),
    removed: (prev?.grants ?? [])
      .filter((g) => !next.grants.some((n) => n.grant_id === g.grant_id))
      .map((g) => g.grantee),
    changed: next.grants
      .filter((g) => before.has(g.grant_id) && before.get(g.grant_id)!.rev !== g.rev)
      .map((g) => ({ grantee: g.grantee, level: g.level, budget: g.budget })),
  };
}

export function grantStoreFor(
  ctx: Pick<AgentContext, "dir" | "agent" | "deviceKey" | "store">,
): GrantStore {
  return new GrantStore({
    dir: path.join(ctx.dir, "grants"),
    identity: {
      ai_id: ctx.agent.actor_id,
      device_id: ctx.agent.device_id,
      device_public_key: ctx.deviceKey.publicKeyB64,
    },
    db: ctx.store.db,
    deviceKey: ctx.deviceKey,
    keyDir: ctx.dir,
  });
}
