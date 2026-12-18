// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { checkWritable } from "../core/host-guard.js";
import { hostContext } from "../core/host-paths.js";
import { spawn } from "../core/host-spawn.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalGrantDocument,
  canonicalGrantJson,
  GRANTS_CAPABILITY,
  GrantRequestCanceledPayloadSchema,
  grantSigningBytes,
  parseSignedGrantDocument,
  type GrantDocument,
  type GrantSignature,
  type SignedGrantDocument,
} from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import { isReleaseBuild } from "../core/buildflags.js";
import { hasPosixModes, isWindows } from "../core/platform.js";
import { approverKeyId, verifyGrantSignature } from "./grants-crypto.js";
import { describeApproval, type ApprovalCard, type CardHints } from "./grants-content.js";
import type { Proposal } from "./grants-propose.js";
import type { GrantStore } from "./grants-store.js";
import { helperGuiAvailable, verifyShippedHelper } from "./helper-dialog.js";
import {
  ApprovalAllowAnswerSchema,
  ApprovalRefusedAnswerSchema,
  encodeHelperRequest,
} from "./helper-protocol.js";
import { approverStatus } from "./approver-pin.js";
import { macScreenState, type ScreenState } from "./native-dialog.js";
import { acquireTurn, holdThroughChildClose, type Turn } from "./window-turn.js";

export const APPROVAL_KEY_FILE = "approval.key";
export const APPROVE_HELPER_NAME = "baoboo-approve-helper";
export const APPROVAL_TIMEOUT_S = 600;
const HELPER_TERMINATION_GRACE_MS = 500;

export interface ApprovalRequest {
  v: 2;
  op: "approve";
  nonce: string;
  key_dir: string;
  prev: SignedGrantDocument | null;
  next_doc: string;
  hints: CardHints;
  timeout_s: number;
}

export type ApprovalResponse =
  | { decision: "allow"; doc: string; sig: GrantSignature; dwell_ms?: number }
  | { decision: "deny"; unanswered?: true }
  | { decision: "refused"; reason: string };

export const REQUEST_ENDED_REASON = "request_ended";
export const CALLER_REFUSED_REASON = "window_refused_caller";
export const CALLER_REFUSED_NOTICE =
  "The approval window opens only for the copy of Baoboo inside the Baoboo app, so nothing was changed and nobody was declined. Open the Baoboo app, or use the baoboo command it installed, and try again.";

export interface ApprovalControl {
  signal?: AbortSignal | undefined;
  onNotShown?: (() => void) | undefined;
  onOpen?: ((open: boolean) => void) | undefined;
}

export const isNotShownReason = (r: string): boolean =>
  r === "store_ok_use_successor" || r === CALLER_REFUSED_REASON || r.startsWith("approver_");

export interface ApprovalChannel {
  readonly kind: "helper-window" | "test";
  request(req: ApprovalRequest, ctl?: ApprovalControl): Promise<ApprovalResponse>;
}

export function parseApprovalResponse(stdout: string, nonce: string): ApprovalResponse {
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  if (lines.length === 0) return { decision: "deny", unanswered: true };
  if (lines.length !== 1) return { decision: "deny" };
  let o: unknown;
  try {
    o = JSON.parse(lines[0]!);
  } catch {
    return { decision: "deny" };
  }
  const a = ApprovalAllowAnswerSchema.safeParse(o);
  if (!a.success) {
    const rf = ApprovalRefusedAnswerSchema.safeParse(o);
    if (rf.success && rf.data.nonce === nonce)
      return { decision: "refused", reason: rf.data.reason };
  }
  if (!a.success || a.data.nonce !== nonce) return { decision: "deny" };
  return {
    decision: "allow",
    doc: a.data.doc,
    sig: { key_id: a.data.sig.key_id, alg: "ed25519", sig: a.data.sig.sig },
    ...(a.data.dwell_ms !== undefined ? { dwell_ms: a.data.dwell_ms } : {}),
  };
}

declare const __BAOBOO_APPROVE_HELPER_SHA256__: string | undefined;
const here = (): string => path.dirname(fileURLToPath(import.meta.url));
const pinnedSha = (): string | undefined =>
  typeof __BAOBOO_APPROVE_HELPER_SHA256__ !== "undefined"
    ? __BAOBOO_APPROVE_HELPER_SHA256__
    : undefined;

function pinFor(
  bin: string,
  o: { sha256?: string | undefined; release?: boolean },
): string | undefined {
  const sha = "sha256" in o ? o.sha256 : pinnedSha();
  if (sha) return sha;
  if (o.release ?? isReleaseBuild()) return undefined;
  try {
    const rows = fs.readFileSync(path.join(path.dirname(bin), "SOURCE.sha256"), "utf8").split("\n");
    for (const l of rows) {
      const m = /^([0-9a-f]{64})\s+(?:\.\/)?prebuilt\/baoboo-approve-helper\s*$/.exec(l);
      if (m) return m[1];
    }
  } catch {
  }
  return undefined;
}

export function findApproveHelper(
  o: { ownDir?: string; sha256?: string | undefined; release?: boolean } = {},
): string | undefined {
  const dir = o.ownDir ?? here();
  const inBuild = "sha256" in o ? o.sha256 : pinnedSha();
  const candidates = inBuild
    ? [path.resolve(dir, "../native", APPROVE_HELPER_NAME)]
    : [path.resolve(dir, "../../native/approve-helper/prebuilt", APPROVE_HELPER_NAME)];
  for (const c of candidates) {
    const pin = pinFor(c, o);
    if (pin && verifyShippedHelper(c, pin)) return c;
  }
  return undefined;
}

export function stageVerifiedHelper(
  bin: string,
  pin: string,
  base: string = hostContext().tmpdir,
): { path: string; cleanup: () => void } | undefined {
  let dir: string | undefined;
  const cleanup = (): void => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    const st = fs.lstatSync(bin);
    if (!st.isFile() || st.isSymbolicLink()) return undefined;
    const bytes = fs.readFileSync(bin);
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== pin.toLowerCase())
      return undefined;
    dir = fs.mkdtempSync(path.join(base, "baoboo-approve-"));
    fs.chmodSync(dir, 0o700);
    const copy = path.join(dir, path.basename(bin));
    fs.writeFileSync(copy, bytes, { mode: 0o500, flag: "wx" });
    if (!verifyShippedHelper(copy, pin)) {
      cleanup();
      return undefined;
    }
    return { path: copy, cleanup };
  } catch {
    cleanup();
    return undefined;
  }
}

export type SpawnApproveHelper = (bin: string) => {
  pid?: number | undefined;
  stdin: { write(s: string): void; end(): void; on(ev: "error", f: (e: unknown) => void): void };
  stdout: { on(ev: "data", f: (b: Buffer) => void): void };
  on(ev: "close" | "error", f: (a?: unknown) => void): void;
  once?(ev: "exit", f: () => void): void;
  kill(signal?: NodeJS.Signals): void;
};

export interface HelperOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  session?: () => string;
  helper?: string;
  spawnHelper?: SpawnApproveHelper;
  graceS?: number;
  ownDir?: string;
  sha256?: string | undefined;
  queueDir?: string;
  screen?: () => ScreenState;
  screenPollMs?: number;
  screenWaitCapMs?: number;
  interactive?: boolean;
}

export const SCREEN_WAIT_CAP_MS = 60 * 60_000;
const ARM_MS = 1000;

const liveHelpers = new Set<{ kill(): void }>();
export function killLiveHelpers(): void {
  for (const c of [...liveHelpers])
    try {
      c.kill();
    } catch {
    }
  liveHelpers.clear();
}
let exitHooked = false;
const hookExit = (): void => {
  if (exitHooked) return;
  exitHooked = true;
  process.once("exit", killLiveHelpers);
};

export function helperExchange(o: HelperOptions = {}):
  | {
      exchange(
        req: { nonce: string; timeout_s: number; key_dirs: readonly string[] },
        line: string | undefined,
        ctl?: ApprovalControl,
      ): Promise<string>;
    }
  | undefined {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin") return undefined;
  if (!o.helper && !helperGuiAvailable(o.env, platform, o.session)) return undefined;
  const build: { ownDir?: string; sha256?: string | undefined } = {
    ...(o.ownDir !== undefined ? { ownDir: o.ownDir } : {}),
    ...("sha256" in o ? { sha256: o.sha256 } : {}),
  };
  const bin = o.helper ?? findApproveHelper(build);
  if (!bin) return undefined;
  const run: SpawnApproveHelper =
    o.spawnHelper ?? ((b) => spawn(b, [], { stdio: ["pipe", "pipe", "ignore"] }) as never);
  const screen: () => ScreenState =
    o.screen ?? (o.helper || process.platform !== "darwin" ? () => "usable" : macScreenState);
  const queueDir = o.queueDir ?? path.join(hostContext().tmpdir, "baoboo-approval-window.q");
  const screenReady = async (ctl: ApprovalControl | undefined): Promise<boolean> => {
    if (o.interactive) return true;
    const probe = (): ScreenState => {
      try {
        return screen();
      } catch (e) {
        if ((e as Error).name === "RealHomeWriteError") throw e;
        return "unknown";
      }
    };
    const until = performance.now() + (o.screenWaitCapMs ?? SCREEN_WAIT_CAP_MS);
    for (;;) {
      const st = probe();
      if (st === "usable" || st === "unknown") return true;
      if (ctl?.signal?.aborted || performance.now() >= until) return false;
      await new Promise<void>((resolve) => {
        const t = setTimeout(done, o.screenPollMs ?? 3000);
        const onAbort = (): void => done();
        function done(): void {
          clearTimeout(t);
          ctl?.signal?.removeEventListener("abort", onAbort);
          resolve();
        }
        ctl?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
  };
  const runChild = (
    req: { nonce: string; timeout_s: number; key_dirs: readonly string[] },
    line: string | undefined,
    ctl: ApprovalControl | undefined,
    takeTurn: () => Turn | undefined,
  ): Promise<string> =>
    new Promise((resolve) => {
      let staged: { path: string; cleanup: () => void } | undefined;
      if (!o.helper) {
        const pin = pinFor(bin, build);
        staged = pin ? stageVerifiedHelper(bin, pin) : undefined;
        if (!staged) return (ctl?.onNotShown?.(), resolve(""));
      }
      let out = "";
      let settled = false;
      let processEnded = false;
      let terminationRequested = false;
      let escalation: ReturnType<typeof setTimeout> | undefined;
      const shown: { at?: number } = {};
      const done = (v: string): void => {
        if (settled) return;
        settled = true;
        if (processEnded) clearTimeout(timer);
        ctl?.signal?.removeEventListener("abort", closeWindow);
        if (shown.at !== undefined) {
          if (v === "" && performance.now() - shown.at < ARM_MS) ctl?.onNotShown?.();
          ctl?.onOpen?.(false);
        }
        resolve(v);
      };
      if (line === undefined) {
        staged?.cleanup();
        return (ctl?.onNotShown?.(), resolve(""));
      }
      if (ctl?.signal?.aborted) {
        staged?.cleanup();
        return (ctl.onNotShown?.(), resolve(""));
      }
      for (const d of req.key_dirs) checkWritable("approval helper key_dir", d);
      let child: ReturnType<SpawnApproveHelper> | undefined;
      try {
        child = run(staged?.path ?? bin);
      } catch {
        staged?.cleanup();
        return (ctl?.onNotShown?.(), resolve(""));
      }
      const kid = child;
      hookExit();
      liveHelpers.add(kid);
      const turn = takeTurn();
      shown.at = performance.now();
      const signalChild = (signal: NodeJS.Signals): void => {
        if (processEnded) return;
        try {
          kid.kill(signal);
        } catch {
        }
      };
      const terminate = (): void => {
        if (!processEnded && !terminationRequested) {
          terminationRequested = true;
          escalation = setTimeout(() => signalChild("SIGKILL"), HELPER_TERMINATION_GRACE_MS);
          escalation.unref?.();
          signalChild("SIGTERM");
        }
        done("");
      };
      const timer = setTimeout(terminate, (req.timeout_s + (o.graceS ?? 10)) * 1000);
      timer.unref?.();
      const closeWindow = (): void => {
        if (settled || out.includes("\n")) return;
        terminate();
      };
      ctl?.signal?.addEventListener("abort", closeWindow, { once: true });
      kid.stdout.on("data", (b) => {
        if (settled) return;
        out += b.toString();
        if (out.length > 64 * 1024) terminate();
      });
      holdThroughChildClose(
        kid,
        () => {
          processEnded = true;
          clearTimeout(escalation);
          if (settled) clearTimeout(timer);
          try {
            liveHelpers.delete(kid);
            staged?.cleanup();
          } finally {
            turn?.release();
          }
        },
        () => done(out),
        terminate,
      );
      kid.stdin.on("error", () => undefined);
      ctl?.onOpen?.(true);
      if (settled) return;
      try {
        kid.stdin.write(line + "\n");
        kid.stdin.end();
      } catch {
      }
    });
  return {
    async exchange(req, line, ctl) {
      if (ctl?.signal?.aborted) return (ctl.onNotShown?.(), "");
      let turn = o.interactive ? undefined : await acquireTurn(queueDir, ctl?.signal);
      if (!o.interactive && !turn) return (ctl?.onNotShown?.(), "");
      try {
        if (!(await screenReady(ctl))) return (ctl?.onNotShown?.(), "");
        if (ctl?.signal?.aborted) return (ctl.onNotShown?.(), "");
        return await runChild(req, line, ctl, () => {
          const transferred = turn;
          turn = undefined;
          return transferred;
        });
      } finally {
        turn?.release();
      }
    },
  };
}

export function helperApprovalChannel(o: HelperOptions = {}): ApprovalChannel | undefined {
  const h = helperExchange(o);
  if (!h) return undefined;
  return {
    kind: "helper-window",
    async request(req, ctl) {
      const line = encodeHelperRequest(req);
      if (line === undefined) return { decision: "deny" };
      const out = await h.exchange(
        { nonce: req.nonce, timeout_s: req.timeout_s, key_dirs: [req.key_dir] },
        line,
        ctl,
      );
      const r = parseApprovalResponse(out, req.nonce);
      if (r.decision === "refused") ctl?.onNotShown?.();
      return r;
    },
  };
}

interface KeyFile {
  v: 1;
  alg: "ed25519";
  pkcs8: string;
}

export function loadApprovalKey(dir: string): crypto.KeyObject | undefined {
  const file = path.join(dir, APPROVAL_KEY_FILE);
  let text: string;
  try {
    if (hasPosixModes() && (fs.statSync(file).mode & 0o077) !== 0) return undefined;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  try {
    const k = JSON.parse(text) as KeyFile;
    if (k.v !== 1 || k.alg !== "ed25519") return undefined;
    return crypto.createPrivateKey({
      key: Buffer.from(k.pkcs8, "base64url"),
      format: "der",
      type: "pkcs8",
    });
  } catch {
    return undefined;
  }
}
export function createApprovalKey(dir: string): crypto.KeyObject {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const der = privateKey.export({ type: "pkcs8", format: "der" });
  const fd = fs.openSync(path.join(dir, APPROVAL_KEY_FILE), "wx", 0o600);
  try {
    fs.writeSync(
      fd,
      JSON.stringify({ v: 1, alg: "ed25519", pkcs8: Buffer.from(der).toString("base64url") }) +
        "\n",
    );
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.writeFileSync(path.join(dir, "approval.pub"), rawPublic(privateKey) + "\n", { mode: 0o644 });
  return privateKey;
}
const rawPublic = (k: crypto.KeyObject): string =>
  String(crypto.createPublicKey(k).export({ format: "jwk" }).x);

export function prepareApproval(
  req: ApprovalRequest,
  ownPublicKey: string | undefined,
):
  | { ok: true; card: ApprovalCard; prevDoc: GrantDocument | null; next: Record<string, unknown> }
  | { ok: false; reason: string } {
  let next: Record<string, unknown>;
  try {
    next = JSON.parse(req.next_doc) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "next_not_json" };
  }
  let prevDoc: GrantDocument | null = null;
  if (req.prev) {
    const p = parseSignedGrantDocument(req.prev);
    if (!p.ok) return { ok: false, reason: `prev_${p.reason}` };
    if (!ownPublicKey) return { ok: false, reason: "no_key" };
    const key = p.document.approvers.find((k) => k.public_key === ownPublicKey);
    if (
      !key ||
      key.key_id !== p.signature.key_id ||
      !verifyGrantSignature(key, p.canonical, p.signature.sig)
    )
      return { ok: false, reason: "prev_not_signed_by_this_key" };
    prevDoc = p.document;
    const n = parseSignedGrantDocument({ doc: req.next_doc, sig: p.signature });
    if (!n.ok) return { ok: false, reason: `next_${n.reason}` };
    if (
      canonicalGrantJson(n.document.approvers as never) !==
      canonicalGrantJson(p.document.approvers as never)
    )
      return { ok: false, reason: "approvers_changed" };
    if (n.document.start_over) return { ok: false, reason: "start_over_in_successor" };
  } else {
    if ("approvers" in next) return { ok: false, reason: "first_document_lists_a_key" };
    if (ownPublicKey && next.start_over !== true)
      return { ok: false, reason: "start_over_required" };
    if (!ownPublicKey && "start_over" in next)
      return { ok: false, reason: "start_over_without_key" };
    try {
      if (canonicalGrantJson(next as never) !== req.next_doc)
        return { ok: false, reason: "next_not_canonical" };
    } catch {
      return { ok: false, reason: "next_not_canonical" };
    }
  }
  const c = describeApproval(prevDoc as never, next as never, req.hints);
  if (!c.ok) return { ok: false, reason: c.reason };
  return { ok: true, card: c.card, prevDoc, next };
}

export function signApproved(
  req: ApprovalRequest,
  key: crypto.KeyObject,
  kind: "local_file",
): { doc: string; sig: GrantSignature } {
  const pub = rawPublic(key);
  const keyId = approverKeyId(pub);
  let doc = req.next_doc;
  if (!req.prev) {
    const next = JSON.parse(req.next_doc) as GrantDocument;
    doc = canonicalGrantDocument({
      ...next,
      approvers: [
        { key_id: keyId, alg: "ed25519", public_key: pub, kind, added_epoch: next.epoch },
      ],
    });
  }
  const sig = crypto.sign(null, Buffer.from(grantSigningBytes(doc)), key).toString("base64url");
  return { doc, sig: { key_id: keyId, alg: "ed25519", sig } };
}

export function localApprovalKey(dir: string): string | "unknown" | undefined {
  try {
    const pub = fs.readFileSync(path.join(dir, "approval.pub"), "utf8").trim();
    return /^[A-Za-z0-9_-]{43}$/.test(pub) ? pub : "unknown";
  } catch {
    return fs.existsSync(path.join(dir, APPROVAL_KEY_FILE)) ? "unknown" : undefined;
  }
}

export type ApproveResult =
  | { result: "allowed"; epoch: number; unticked?: string[] }
  | { result: "declined"; unanswered?: true }
  | { result: "failed"; reason: string };

export async function approveProposal(o: {
  store: GrantStore;
  proposal: Proposal;
  channel: ApprovalChannel;
  deviceKey: DeviceKey;
  keyDir: string;
  hints: CardHints;
  meta?: Record<string, unknown>;
  signal?: AbortSignal;
  onNotShown?: () => void;
}): Promise<ApproveResult> {
  const keyState = approverStatus(o.keyDir);
  if (keyState !== "ok" && keyState !== "unpinned")
    return { result: "failed", reason: `approver_${keyState}` };
  const nonce = crypto.randomBytes(16).toString("hex");
  let nextDoc = o.proposal.next_doc;
  if (o.proposal.mode === "fresh") {
    if (o.store.read().state === "ok")
      return { result: "failed", reason: "store_ok_use_successor" };
    const local = localApprovalKey(o.keyDir);
    if (local === "unknown") return { result: "failed", reason: "approver_key_unknown" };
    if (local)
      nextDoc = canonicalGrantJson({
        ...(JSON.parse(nextDoc) as object),
        start_over: true,
      } as never);
  }
  const req: ApprovalRequest = {
    v: 2,
    op: "approve",
    nonce,
    key_dir: o.keyDir,
    prev: o.proposal.prev ?? null,
    next_doc: nextDoc,
    hints: o.hints,
    timeout_s: APPROVAL_TIMEOUT_S,
  };
  let started = performance.now();
  const r = await o.channel.request(req, {
    signal: o.signal,
    onNotShown: o.onNotShown,
    onOpen: (open) => {
      if (open) started = performance.now();
    },
  });
  if (r.decision === "refused") return { result: "failed", reason: CALLER_REFUSED_REASON };
  if (r.decision !== "allow") {
    const ranOut = performance.now() - started >= (APPROVAL_TIMEOUT_S - 2) * 1000;
    return r.unanswered || ranOut || o.signal?.aborted === true
      ? { result: "declined", unanswered: true }
      : { result: "declined" };
  }
  if (o.signal?.aborted) return { result: "failed", reason: REQUEST_ENDED_REASON };
  const p = parseSignedGrantDocument({ doc: r.doc, sig: r.sig });
  if (!p.ok) return { result: "failed", reason: `signed_${p.reason}` };
  let unticked: string[] = [];
  if (o.proposal.mode === "successor") {
    if (r.doc !== o.proposal.next_doc) {
      const gone = untickedRows(o.proposal.next_doc, r.doc);
      if (!gone) return { result: "failed", reason: "signed_another_document" };
      unticked = gone;
    }
  } else {
    const { approvers, ...rest } = p.document;
    const signedText = canonicalGrantJson(rest as never);
    if (signedText !== nextDoc) {
      const gone = untickedRows(nextDoc, signedText);
      if (!gone) return { result: "failed", reason: "signed_another_document" };
      unticked = gone;
    }
    if (approvers.length !== 1) return { result: "failed", reason: "signed_another_document" };
    const k = approvers[0]!;
    if (
      k.kind !== "local_file" ||
      k.added_epoch !== p.document.epoch ||
      k.key_id !== approverKeyId(k.public_key)
    )
      return { result: "failed", reason: "signed_another_document" };
    if (!verifyGrantSignature(k, p.canonical, r.sig.sig))
      return { result: "failed", reason: "bad_signature" };
  }
  const dwell = r.dwell_ms ?? Math.round(performance.now() - started);
  let ended = false;
  const c = await o.store.whenLocked(() => {
    if (o.signal?.aborted) {
      ended = true;
      return { ok: false as const, reason: REQUEST_ENDED_REASON };
    }
    return o.store.commitDocument({ doc: r.doc, sig: r.sig }, o.proposal.mode, {
      deviceKey: o.deviceKey,
      meta: { ...(o.meta ?? {}), surface: o.channel.kind, dwell_ms: dwell },
    });
  });
  if (ended) return { result: "failed", reason: REQUEST_ENDED_REASON };
  if (!c.ok) return { result: "failed", reason: c.reason };
  return { result: "allowed", epoch: c.epoch, ...(unticked.length ? { unticked } : {}) };
}

export function untickedRows(asked: string, signed: string): string[] | undefined {
  type Doc = Record<string, unknown> & { audiences?: Array<{ audience_id: string }> };
  const a = JSON.parse(asked) as Doc;
  const s = JSON.parse(signed) as Doc;
  const kept = new Set((s.audiences ?? []).map((r) => r.audience_id));
  const gone = (a.audiences ?? [])
    .filter((r) => !kept.has(r.audience_id))
    .map((r) => r.audience_id);
  if (gone.length === 0 || kept.size === 0) return undefined;
  return canonicalGrantJson({ ...s, audiences: a.audiences } as never) ===
    canonicalGrantJson(a as never)
    ? gone
    : undefined;
}

export function scriptedApprovalChannel(o: {
  answer: (card: ApprovalCard, req: ApprovalRequest) => boolean;
  shown?: ApprovalCard[];
  untick?: (card: ApprovalCard) => string[];
}): ApprovalChannel {
  return {
    kind: "test",
    async request(req, ctl) {
      if (ctl?.signal?.aborted) return { decision: "deny", unanswered: true };
      const key = loadApprovalKey(req.key_dir);
      const prep = prepareApproval(req, key ? rawPublic(key) : undefined);
      if (!prep.ok) return { decision: "deny" };
      o.shown?.push(prep.card);
      if (!o.answer(prep.card, req)) return { decision: "deny" };
      const k = key ?? (req.prev ? undefined : createApprovalKey(req.key_dir));
      if (!k) return { decision: "deny" };
      const off = new Set(o.untick?.(prep.card) ?? []);
      if (off.size === 0) return { decision: "allow", ...signApproved(req, k, "local_file") };
      const j = JSON.parse(req.next_doc) as { audiences: Array<{ audience_id: string }> };
      j.audiences = j.audiences.filter((r) => !off.has(r.audience_id));
      const next_doc = canonicalGrantJson(j as never);
      return { decision: "allow", ...signApproved({ ...req, next_doc }, k, "local_file") };
    },
  };
}

export const isApprovalPlatformSupported = (
  platform: NodeJS.Platform = process.platform,
): boolean => platform === "darwin" || (!isWindows(platform) && platform === "linux");


export class ApprovalWindows {
  private readonly open_ = new Map<string, AbortController>();
  private readonly early = new Set<string>();
  static readonly EARLY_MAX = 256;

  open(requestId: string): { signal: AbortSignal; release(): void } {
    const id = requestId.toLowerCase();
    const ac = new AbortController();
    if (this.early.delete(id)) ac.abort();
    else this.open_.set(id, ac);
    return {
      signal: ac.signal,
      release: () => {
        if (this.open_.get(id) === ac) this.open_.delete(id);
      },
    };
  }

  cancel(requestId: string): boolean {
    const id = requestId.toLowerCase();
    const ac = this.open_.get(id);
    if (ac) {
      this.open_.delete(id);
      ac.abort();
      return true;
    }
    this.early.add(id);
    while (this.early.size > ApprovalWindows.EARLY_MAX)
      this.early.delete(this.early.values().next().value!);
    return false;
  }

  rememberedCancels(): number {
    return this.early.size;
  }
}

export function handleGrantRequestCanceled(
  payload: unknown,
  windows: ApprovalWindows,
  declared: readonly string[] | undefined,
): { closed: boolean; why: "closed" | "no_open_window" | "invalid" | "not_declared" } {
  if (!declared?.includes(GRANTS_CAPABILITY)) return { closed: false, why: "not_declared" };
  const p = GrantRequestCanceledPayloadSchema.safeParse(payload);
  if (!p.success) return { closed: false, why: "invalid" };
  return windows.cancel(p.data.request_id)
    ? { closed: true, why: "closed" }
    : { closed: false, why: "no_open_window" };
}
