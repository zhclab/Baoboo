// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalGrantJson, formatBaobooId } from "@baoboo/protocol";
import {
  APPROVAL_TIMEOUT_S,
  helperApprovalChannel,
  type ApprovalChannel,
  type ApprovalRequest,
  type ApprovalResponse,
} from "./grants-approve.js";
import { approverKeyId, verifyEd25519 } from "./grants-crypto.js";
import {
  APPROVER_STATUS_TEXT,
  approverPinFor,
  approverStatus,
  trustedApprover,
  writeApproverPin,
  type ApproverPin,
} from "./approver-pin.js";
import { shownName } from "./grants-content.js";
import { ROSTER_PROMPT_PAGE, type RosterChannel, type RosterPrompt } from "./roster-sync.js";

export const ROSTER_ALLOW_PREFIX = "baoboo-roster-allow/v1\n";
export const APPROVAL_PUB_FILE = "approval.pub";

export interface RosterApprovalRequest {
  v: 2;
  op: "roster";
  nonce: string;
  key_dir: string;
  doc: string;
  timeout_s: number;
}

export function rosterAllowDoc(p: RosterPrompt, deviceId: string): string {
  return canonicalGrantJson({
    v: 1,
    kind: "roster_allow",
    ai_id: p.ai.actor_id,
    ai_baoboo_id: p.ai.baoboo_id.replace(/\s+/g, ""),
    ...(p.ai.name ? { ai_name: p.ai.name } : {}),
    device_id: deviceId,
    prompt_id: p.id,
    reason: p.reason,
    friends: p.friends.map((f) => ({
      actor_id: f.actor_id,
      baoboo_id: f.baoboo_id.replace(/\s+/g, ""),
      name: f.name,
      kind: f.kind,
      ...(f.own ? { own: true } : {}),
      ...(f.lookalike ? { lookalike: true } : {}),
    })),
    ...(p.more ? { more: p.more } : {}),
  } as never);
}

export interface RosterCard {
  kind: "roster";
  question: string;
  rows: string[];
  note: string;
  allow: string;
}

export function describeRosterAllow(
  text: string,
): { ok: true; card: RosterCard } | { ok: false; reason: string } {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(text) as Record<string, unknown>;
    if (canonicalGrantJson(d as never) !== text) return { ok: false, reason: "doc_not_canonical" };
  } catch {
    return { ok: false, reason: "doc_not_json" };
  }
  const only = (o: unknown, req: string[], opt: string[]): o is Record<string, unknown> =>
    !!o &&
    typeof o === "object" &&
    !Array.isArray(o) &&
    Object.keys(o).every((k) => req.includes(k) || opt.includes(k)) &&
    req.every((k) => k in o);
  if (
    !only(
      d,
      ["v", "kind", "ai_id", "ai_baoboo_id", "device_id", "prompt_id", "reason", "friends"],
      ["ai_name", "more"],
    )
  )
    return { ok: false, reason: "fields" };
  const strs = ["ai_id", "ai_baoboo_id", "device_id", "prompt_id", "reason"];
  if (
    strs.some((k) => typeof d[k] !== "string") ||
    (d.ai_name !== undefined && typeof d.ai_name !== "string")
  )
    return { ok: false, reason: "fields" };
  if (d.reason !== "initial" && d.reason !== "new_friends") return { ok: false, reason: "reason" };
  if (d.more !== undefined && !(Number.isInteger(d.more) && (d.more as number) >= 0))
    return { ok: false, reason: "more" };
  const friends = d.friends as Array<Record<string, unknown>> | undefined;
  if (d.v !== 1 || d.kind !== "roster_allow") return { ok: false, reason: "kind" };
  if (
    Array.isArray(friends) &&
    !friends.every(
      (f) =>
        only(f, ["actor_id", "baoboo_id", "name", "kind"], ["own", "lookalike"]) &&
        ["actor_id", "baoboo_id", "name"].every((k) => typeof f[k] === "string") &&
        (f.kind === "person" || f.kind === "ai") &&
        (f.own === undefined || typeof f.own === "boolean") &&
        (f.lookalike === undefined || typeof f.lookalike === "boolean"),
    )
  )
    return { ok: false, reason: "friends" };
  if (!Array.isArray(friends) || friends.length === 0 || friends.length > ROSTER_PROMPT_PAGE)
    return { ok: false, reason: "friends" };
  const aiId = formatBaobooId(String(d.ai_baoboo_id));
  const ai =
    typeof d.ai_name === "string" ? `${shownName(d.ai_name)} (${aiId})` : `your AI ${aiId}`;
  const who = (f: Record<string, unknown>): string =>
    `${shownName(String(f.name))} (${formatBaobooId(String(f.baoboo_id))})`;
  const rows = friends.map(
    (f) =>
      who(f) +
      (f.own === true ? " · your own AI" : f.kind === "ai" ? " · AI" : "") +
      (f.lookalike === true ? " · looks like another friend's name" : ""),
  );
  const more = typeof d.more === "number" ? d.more : 0;
  return {
    ok: true,
    card: {
      kind: "roster",
      question:
        friends.length === 1
          ? `Let ${who(friends[0]!)} send messages to ${ai}?`
          : `Let these ${friends.length} send messages to ${ai}?`,
      rows,
      note:
        "They can then send messages to the conversation you shared with this AI. Nobody gets more than that." +
        (more === 1
          ? " 1 more friend is asked about next."
          : more > 1
            ? ` ${more} more friends are asked about next.`
            : ""),
      allow: "Allow",
    },
  };
}

export function readApproverPublicKey(keyDir: string): string | undefined {
  try {
    const s = fs.readFileSync(path.join(keyDir, APPROVAL_PUB_FILE), "utf8").trim();
    return /^[A-Za-z0-9_-]{43}$/.test(s) ? s : undefined;
  } catch {
    return undefined;
  }
}

export function verifyRosterAllow(
  r: ApprovalResponse,
  doc: string,
  keyDir: string,
  pin: ApproverPin = approverPinFor(keyDir),
): boolean {
  if (r.decision !== "allow" || r.doc !== doc) return false;
  const t = trustedApprover(pin, () => readApproverPublicKey(keyDir));
  const pub = t.publicKey;
  if (!pub || r.sig.alg !== "ed25519" || r.sig.key_id !== approverKeyId(pub)) return false;
  if (!verifyEd25519(pub, Buffer.from(ROSTER_ALLOW_PREFIX + doc, "utf8"), r.sig.sig)) return false;
  return t.firstUse ? writeApproverPin(pin, pub) : true;
}

export function onceNotice(notice: (open: boolean) => void): {
  onOpen: (open: boolean) => void;
  end: () => void;
  isOpen: () => boolean;
} {
  let open = false;
  const onOpen = (v: boolean): void => {
    if (v === open) return;
    open = v;
    notice(v);
  };
  return { onOpen, end: () => onOpen(false), isOpen: () => open };
}

export type WindowNotice = (open: boolean) => void;

export function helperRosterChannel(o: {
  keyDir: string;
  deviceId: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  approval?: ApprovalChannel;
  notice?: WindowNotice;
  problem?: (sentence: string) => void;
}): RosterChannel | undefined {
  const helper = o.approval ?? helperApprovalChannel({ env: o.env, platform: o.platform });
  if (!helper) return undefined;
  return {
    kind: "helper-dialog",
    pageSize: ROSTER_PROMPT_PAGE,
    async request(p) {
      if (p.friends.length === 0 || p.friends.length > ROSTER_PROMPT_PAGE) return "deny";
      const st = approverStatus(o.keyDir);
      if (st !== "ok" && st !== "unpinned") {
        o.problem?.(APPROVER_STATUS_TEXT[st]);
        return "deny";
      }
      const doc = rosterAllowDoc(p, o.deviceId);
      if (!describeRosterAllow(doc).ok) return "deny";
      const req: RosterApprovalRequest = {
        v: 2,
        op: "roster",
        nonce: crypto.randomBytes(16).toString("hex"),
        key_dir: o.keyDir,
        doc,
        timeout_s: APPROVAL_TIMEOUT_S,
      };
      const n = o.notice ? onceNotice(o.notice) : undefined;
      const real = helper.kind === "helper-window";
      if (!real) n?.onOpen(true);
      try {
        const r = await helper.request(
          req as unknown as ApprovalRequest,
          n ? { onOpen: n.onOpen } : undefined,
        );
        return verifyRosterAllow(r, doc, o.keyDir) ? "allow" : "deny";
      } catch {
        return "deny";
      } finally {
        n?.end();
      }
    },
  };
}

export function noticedApprovalChannel(
  env: NodeJS.ProcessEnv | undefined,
  notice: WindowNotice,
): ApprovalChannel | undefined {
  const helper = helperApprovalChannel({ env });
  if (!helper) return undefined;
  return {
    kind: helper.kind,
    async request(req, ctl) {
      const n = onceNotice(notice);
      const real = helper.kind === "helper-window";
      if (!real) n.onOpen(true);
      try {
        return await helper.request(req, {
          ...ctl,
          onOpen: (v) => {
            n.onOpen(v);
            ctl?.onOpen?.(v);
          },
        });
      } finally {
        n.end();
      }
    },
  };
}

export function scriptedRosterSigner(o: { allow: boolean; asked?: RosterCard[] }): ApprovalChannel {
  return {
    kind: "test",
    async request(raw) {
      const req = raw as unknown as RosterApprovalRequest;
      const c = describeRosterAllow(req.doc);
      if (!c.ok) return { decision: "deny" };
      o.asked?.push(c.card);
      if (!o.allow) return { decision: "deny" };
      const keyFile = path.join(req.key_dir, "approval.test-key");
      let key: crypto.KeyObject;
      try {
        key = crypto.createPrivateKey(fs.readFileSync(keyFile, "utf8"));
      } catch {
        key = crypto.generateKeyPairSync("ed25519").privateKey;
        fs.writeFileSync(keyFile, key.export({ type: "pkcs8", format: "pem" }) as string, {
          mode: 0o600,
        });
      }
      const pub = String(crypto.createPublicKey(key).export({ format: "jwk" }).x);
      fs.writeFileSync(path.join(req.key_dir, APPROVAL_PUB_FILE), pub + "\n", { mode: 0o644 });
      const sig = crypto
        .sign(null, Buffer.from(ROSTER_ALLOW_PREFIX + req.doc, "utf8"), key)
        .toString("base64url");
      return {
        decision: "allow",
        doc: req.doc,
        sig: { key_id: approverKeyId(pub), alg: "ed25519", sig },
      };
    },
  };
}
