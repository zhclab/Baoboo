// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hostContext } from "../core/host-paths.js";
import { anchorRoot } from "./roster-anchor.js";
import { canonicalGrantJson, formatBaobooId } from "@baoboo/protocol";
import type { ApprovalResponse } from "./grants-approve.js";
import { approverKeyId, verifyEd25519 } from "./grants-crypto.js";
import { shownName } from "./grants-content.js";

export const APPROVER_PIN_FILE = "approval.pin";
const PUB = /^[A-Za-z0-9_-]{43}$/;

export interface ApproverPin {
  readonly places: readonly string[];
}

export function approverPinFor(
  keyDir: string,
  o: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; home?: string | undefined } = {},
): ApproverPin {
  const places = [path.join(keyDir, APPROVER_PIN_FILE)];
  const root = anchorRoot({ ...o, env: o.env ?? hostContext().env });
  if (root) {
    let real = keyDir;
    try {
      real = fs.realpathSync(keyDir);
    } catch {
    }
    const id = crypto.createHash("sha256").update(real).digest("hex").slice(0, 16);
    places.push(path.join(root, "approver-pin", id));
  }
  return { places };
}

export type PinState =
  | { state: "unpinned" }
  | { state: "pinned"; publicKey: string }
  | { state: "conflict" };

export function readApproverPin(pin: ApproverPin): PinState {
  const seen: string[] = [];
  for (const f of pin.places) {
    let text: string;
    try {
      text = fs.readFileSync(f, "utf8").trim();
    } catch (e) {
      if ((e as { code?: string }).code === "ENOENT") continue;
      return { state: "conflict" };
    }
    if (!PUB.test(text)) return { state: "conflict" };
    seen.push(text);
  }
  if (seen.length === 0) return { state: "unpinned" };
  if (seen.length < pin.places.length) return { state: "conflict" };
  if (seen.some((s) => s !== seen[0])) return { state: "conflict" };
  return { state: "pinned", publicKey: seen[0]! };
}

export function writeApproverPin(pin: ApproverPin, publicKey: string): boolean {
  if (!PUB.test(publicKey)) return false;
  for (const f of pin.places) {
    if (fs.existsSync(f)) continue;
    const tmp = `${f}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, publicKey + "\n", { mode: 0o600 });
      fs.linkSync(tmp, f);
    } catch {
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
  const after = readApproverPin(pin);
  return after.state === "pinned" && after.publicKey === publicKey;
}

export function trustedApprover(
  pin: ApproverPin,
  readFileKey: () => string | undefined,
): { publicKey?: string; firstUse: boolean } {
  const p = readApproverPin(pin);
  if (p.state === "pinned") return { publicKey: p.publicKey, firstUse: false };
  if (p.state === "conflict") return { firstUse: false };
  const k = readFileKey();
  return k ? { publicKey: k, firstUse: true } : { firstUse: true };
}

export type ApproverStatus = "unpinned" | "ok" | "key_lost" | "key_changed" | "pin_conflict";

export const REPAIR_COMMAND = "baoboo allow --repair-key";

export const APPROVER_STATUS_TEXT: Record<Exclude<ApproverStatus, "unpinned" | "ok">, string> = {
  key_lost: `This computer's approval key is missing (it was deleted, or a backup was restored), so no window can confirm who may use this AI. To fix it, run \`${REPAIR_COMMAND}\` on this computer and click "Trust this key" in the Baoboo window.`,
  key_changed: `This computer's approval key is not the one Baoboo trusted before, so its confirmations are refused. If you replaced it yourself, run \`${REPAIR_COMMAND}\` on this computer and click "Trust this key" in the Baoboo window. If you didn't, don't trust it yet: something on this computer changed it. Leave the files as they are and check what else runs as you before you repair it.`,
  pin_conflict: `Baoboo's records of which approval key it trusts do not agree (one may have been changed or planted), so confirmations are refused. To fix it, run \`${REPAIR_COMMAND}\` on this computer and click "Trust this key" in the Baoboo window.`,
};

const readPub = (keyDir: string): string | undefined => {
  try {
    const t = fs.readFileSync(path.join(keyDir, "approval.pub"), "utf8").trim();
    return PUB.test(t) ? t : undefined;
  } catch {
    return undefined;
  }
};

export function approverStatus(
  keyDir: string,
  pin: ApproverPin = approverPinFor(keyDir),
): ApproverStatus {
  const p = readApproverPin(pin);
  if (p.state === "unpinned") return "unpinned";
  if (p.state === "conflict") return "pin_conflict";
  if (!fs.existsSync(path.join(keyDir, "approval.key"))) return "key_lost";
  return readPub(keyDir) === p.publicKey ? "ok" : "key_changed";
}

const canon = (v: unknown): string | undefined => {
  try {
    return canonicalGrantJson(v as Parameters<typeof canonicalGrantJson>[0]);
  } catch {
    return undefined;
  }
};

export const REPIN_PREFIX = "baoboo-approver-repin/v1\n";

export function repinDoc(x: {
  aiId: string;
  aiBaobooId: string;
  aiName?: string | undefined;
  deviceId: string;
  promptId: string;
  reason: Exclude<ApproverStatus, "unpinned" | "ok">;
  oldKeyId?: string | undefined;
}): string {
  return canonicalGrantJson({
    v: 1,
    kind: "approver_repin",
    ai_id: x.aiId,
    ai_baoboo_id: x.aiBaobooId.replace(/\s+/g, ""),
    ...(x.aiName ? { ai_name: x.aiName } : {}),
    device_id: x.deviceId,
    prompt_id: x.promptId,
    reason: x.reason,
    ...(x.oldKeyId ? { old_key_id: x.oldKeyId } : {}),
  });
}

const REPIN_WHY: Record<string, string> = {
  key_lost: "This computer's approval key is missing (deleted, or a backup was restored).",
  key_changed: "This computer's approval key is not the one Baoboo trusted before.",
  pin_conflict: "Baoboo's records of the trusted approval key do not agree.",
};

export const keyFingerprint = (keyId: string): string => keyId.replace(/(.{4})(?=.)/g, "$1 ");

export function describeRepin(
  doc: string,
  newPublicKey?: string,
):
  | {
      ok: true;
      card: { kind: "repin"; question: string; rows: string[]; note: string; allow: string };
    }
  | { ok: false } {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(doc) as Record<string, unknown>;
  } catch {
    return { ok: false };
  }
  if (canon(j) !== doc || j.v !== 1 || j.kind !== "approver_repin") return { ok: false };
  const REQUIRED = ["v", "kind", "ai_id", "ai_baoboo_id", "device_id", "prompt_id", "reason"];
  const OPTIONAL = ["ai_name", "old_key_id"];
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false };
  if (Object.keys(j).some((k) => !REQUIRED.includes(k) && !OPTIONAL.includes(k)))
    return { ok: false };
  for (const k of REQUIRED.slice(2)) if (typeof j[k] !== "string") return { ok: false };
  if (j.ai_name !== undefined && typeof j.ai_name !== "string") return { ok: false };
  const why = Object.hasOwn(REPIN_WHY, j.reason as string)
    ? REPIN_WHY[j.reason as string]
    : undefined;
  if (!why || typeof j.ai_baoboo_id !== "string") return { ok: false };
  const old = j.old_key_id;
  if (old !== undefined && (typeof old !== "string" || !/^[0-9a-f]{32}$/.test(old)))
    return { ok: false };
  const id = formatBaobooId(j.ai_baoboo_id);
  const ai = typeof j.ai_name === "string" ? `${shownName(j.ai_name)} (${id})` : `your AI ${id}`;
  return {
    ok: true,
    card: {
      kind: "repin",
      question: `Trust this computer's approval key for ${ai} from now on?`,
      rows: [
        why,
        newPublicKey
          ? `Key to trust: ${keyFingerprint(approverKeyId(newPublicKey))}`
          : "Key to trust: a new key, made when you click",
        typeof old === "string"
          ? `Key trusted until now: ${keyFingerprint(old)}`
          : "Key trusted until now: none recorded",
      ],
      note: `Only allow this if you just started the repair yourself with ${REPAIR_COMMAND}. This trusts the current key for approvals on this Mac.`,
      allow: "Trust this key",
    },
  };
}

export function verifyRepinAnswer(r: ApprovalResponse, asked: string): string | undefined {
  if (r.decision !== "allow") return undefined;
  let signed: Record<string, unknown>;
  try {
    signed = JSON.parse(r.doc) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const pub = signed.public_key;
  if (typeof pub !== "string" || !PUB.test(pub)) return undefined;
  const { public_key: _drop, ...rest } = signed;
  void _drop;
  if (canon(rest) !== asked || canon(signed) !== r.doc) return undefined;
  if (r.sig.alg !== "ed25519" || r.sig.key_id !== approverKeyId(pub)) return undefined;
  return verifyEd25519(pub, Buffer.from(REPIN_PREFIX + r.doc, "utf8"), r.sig.sig) ? pub : undefined;
}

export function repinApprover(pin: ApproverPin, publicKey: string): boolean {
  if (!PUB.test(publicKey)) return false;
  for (const f of pin.places) fs.rmSync(f, { force: true });
  return writeApproverPin(pin, publicKey);
}
