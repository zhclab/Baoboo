// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import {
  OWNER_TURN_LIMITS,
  OWNER_TURN_SCHEMA,
  OWNER_DEVICE_SCHEMA,
  OwnerDeviceOffMetadataSchema,
  OWNER_DEVICE_OFF_SCHEMA,
  OwnerDeviceMetadataSchema,
  OwnerPermissionSignatureSchema,
  OwnerTurnMetadataSchema,
  OWNER_PERMISSION_INPUT_MAX,
  ownerPermissionActionText,
  ownerDeviceCode,
  ownerTurnSigningBytes,
  type OwnerDevice,
  type OwnerDeviceMetadata,
  type OwnerRow,
} from "@baoboo/protocol";
import type { Store } from "../core/store.js";
import type { DeviceKey } from "../core/keys.js";
import type { GrantStore, GrantStoreView } from "./grants-store.js";
import { approverKeyId, sha256Hex, verifyEd25519 } from "./grants-crypto.js";
import { effectiveSnapshot } from "./modes.js";

export const OWNER_TURN_REFUSALS = [
  "no_signature",
  "bad_metadata",
  "no_pinned_owner",
  "not_the_owner",
  "sender_not_a_person",
  "relayed",
  "store_not_ok",
  "sharing_off",
  "source_switched",
  "kill_switch",
  "no_device_row",
  "key_not_allowed",
  "key_removed",
  "bad_signature",
  "edited",
  "revoked",
  "attachments_unavailable",
  "too_old",
  "from_the_future",
  "replayed",
] as const;
export type OwnerTurnRefusal = (typeof OWNER_TURN_REFUSALS)[number];

export interface OwnerTurnFacts {
  pinnedOwnerId: string | null;
  aiId: string;
  conversationId: string;
  message: {
    sender: { id: string; type: string };
    client_msg_id: string;
    content: string | null;
    metadata: unknown;
    edited_at?: string | null;
    revoked_at?: string | null;
    attachments: ReadonlyArray<unknown>;
  };
  originHumanId?: string | null | undefined;
  attachmentSha256: ReadonlyArray<string> | null;
  grants: {
    state: string;
    owner_id?: string;
    ai_id?: string;
    owner_rows: readonly OwnerRow[];
    owner_devices_off: readonly string[];
    sharing: boolean;
  };
  sourceSwitched: boolean;
  killed: boolean;
  now: number;
}

export type OwnerTurnVerdict =
  | { verified: true; keyId: string; deviceName: string; signedAt: string }
  | { verified: false; reason: OwnerTurnRefusal };

const no = (reason: OwnerTurnRefusal): OwnerTurnVerdict => ({ verified: false, reason });

export function allowedDevice(
  rows: readonly OwnerRow[],
  off: readonly string[],
  keyId: string,
): { ok: true; device: OwnerDevice } | { ok: false; reason: OwnerTurnRefusal } {
  const row = rows.find((r) => r.kind === "owner_devices");
  if (row?.kind !== "owner_devices") return { ok: false, reason: "no_device_row" };
  const device = row.devices.find((d) => d.key_id === keyId);
  if (!device) return { ok: false, reason: "key_not_allowed" };
  if (off.includes(keyId)) return { ok: false, reason: "key_removed" };
  if (approverKeyId(device.public_key) !== device.key_id)
    return { ok: false, reason: "key_not_allowed" };
  return { ok: true, device };
}

export function verifyOwnerTurn(f: OwnerTurnFacts): OwnerTurnVerdict {
  const md = f.message.metadata as { schema?: unknown } | null | undefined;
  if (!md || typeof md !== "object" || md.schema !== OWNER_TURN_SCHEMA) return no("no_signature");
  const m = OwnerTurnMetadataSchema.safeParse(md);
  if (!m.success) return no("bad_metadata");
  const pinned = f.pinnedOwnerId?.toLowerCase();
  if (!pinned) return no("no_pinned_owner");
  if (f.message.sender.type !== "human") return no("sender_not_a_person");
  const sender = f.message.sender.id.toLowerCase();
  if (sender !== pinned) return no("not_the_owner");
  if (f.originHumanId && f.originHumanId.toLowerCase() !== sender) return no("relayed");
  if (f.killed) return no("kill_switch");
  if (f.grants.state !== "ok") return no("store_not_ok");
  if (
    f.grants.owner_id?.toLowerCase() !== pinned ||
    f.grants.ai_id?.toLowerCase() !== f.aiId.toLowerCase()
  )
    return no("store_not_ok");
  if (!f.grants.sharing) return no("sharing_off");
  if (f.sourceSwitched) return no("source_switched");
  if (f.message.revoked_at) return no("revoked");
  if (f.message.edited_at) return no("edited");
  const dev = allowedDevice(f.grants.owner_rows, f.grants.owner_devices_off, m.data.key_id);
  if (!dev.ok) return no(dev.reason);
  if (f.message.attachments.length > 0 && f.attachmentSha256 === null)
    return no("attachments_unavailable");
  const hashes = f.attachmentSha256 ?? [];
  if (hashes.length !== f.message.attachments.length) return no("attachments_unavailable");
  let bytes: Uint8Array;
  try {
    bytes = ownerTurnSigningBytes({
      kind: "turn",
      owner_id: pinned,
      ai_id: f.aiId.toLowerCase(),
      conversation_id: f.conversationId.toLowerCase(),
      client_msg_id: f.message.client_msg_id.toLowerCase(),
      text_sha256: sha256Hex(Buffer.from(f.message.content ?? "", "utf8")),
      attachments: hashes.map((h) => h.toLowerCase()),
      signed_at: m.data.signed_at,
      key_id: m.data.key_id,
    });
  } catch {
    return no("bad_metadata");
  }
  if (!verifyEd25519(dev.device.public_key, bytes, m.data.sig)) return no("bad_signature");
  const at = Date.parse(m.data.signed_at);
  if (at - f.now > OWNER_TURN_LIMITS.future_skew_ms) return no("from_the_future");
  if (f.now - at > OWNER_TURN_LIMITS.deadline_ms) return no("too_old");
  return {
    verified: true,
    keyId: m.data.key_id,
    deviceName: dev.device.name,
    signedAt: m.data.signed_at,
  };
}

const REPLAY_SCHEMA = `
CREATE TABLE IF NOT EXISTS owner_turn_used (
  client_msg_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, signed_at INTEGER NOT NULL, at INTEGER NOT NULL
);
`;

export class OwnerTurnReplay {
  constructor(private readonly store: Store) {
    store.db.exec(REPLAY_SCHEMA);
  }
  bind(clientMsgId: string, messageId: string, signedAt: string, now = Date.now()): boolean {
    const db = this.store.db;
    const key = clientMsgId.toLowerCase();
    db.prepare(
      "INSERT OR IGNORE INTO owner_turn_used (client_msg_id, message_id, signed_at, at) VALUES (?, ?, ?, ?)",
    ).run(key, messageId.toLowerCase(), Date.parse(signedAt), now);
    const row = db
      .prepare("SELECT message_id FROM owner_turn_used WHERE client_msg_id = ?")
      .get(key) as { message_id: string } | undefined;
    db.prepare("DELETE FROM owner_turn_used WHERE signed_at < ?").run(
      now - OWNER_TURN_LIMITS.deadline_ms - 24 * 60 * 60 * 1000,
    );
    return row?.message_id === messageId.toLowerCase();
  }
}

export type OwnerTurnSession =
  | { state: "open"; idle: boolean; windows: number; waitingForPermission?: boolean }
  | { state: "closed" }
  | { state: "unknown" };

export interface OwnerTurnRouteFacts {
  host: string;
  session: OwnerTurnSession;
  liveDelivery: boolean;
  resume: boolean;
  withinDeadline: boolean;
}

export type OwnerTurnRoute =
  | { kind: "live" }
  | { kind: "resume" }
  | { kind: "wait"; why: "busy" | "two_windows" | "permission" | "unknown" | "open_elsewhere" }
  | { kind: "expired" }
  | { kind: "unsupported" };

export function ownerTurnRoute(f: OwnerTurnRouteFacts): OwnerTurnRoute {
  if (!f.withinDeadline) return { kind: "expired" };
  const s = f.session;
  if (s.state === "closed") return f.resume ? { kind: "resume" } : { kind: "unsupported" };
  if (s.state === "unknown") return { kind: "wait", why: "unknown" };
  if (!f.liveDelivery)
    return f.resume ? { kind: "wait", why: "open_elsewhere" } : { kind: "unsupported" };
  if (s.windows > 1) return { kind: "wait", why: "two_windows" };
  if (s.waitingForPermission) return { kind: "wait", why: "permission" };
  if (!s.idle) return { kind: "wait", why: "busy" };
  return { kind: "live" };
}

export function ownerTurnResumeMode(snapshot: string | null | undefined): string {
  return effectiveSnapshot(snapshot);
}


export function signedPermissionAllows(o: {
  pinnedOwnerId: string | null;
  aiId: string;
  conversationId: string;
  requestId: string;
  decision: string;
  signature: unknown;
  action: { toolName: string; inputJson: string; cwd: string | null };
  owner_rows: readonly OwnerRow[];
  owner_devices_off: readonly string[];
  askedAt: number;
  now: number;
}): boolean {
  if (o.decision !== "allow" || !o.pinnedOwnerId) return false;
  if (o.action.inputJson.length > OWNER_PERMISSION_INPUT_MAX) return false;
  const s = OwnerPermissionSignatureSchema.safeParse(o.signature);
  if (!s.success) return false;
  const dev = allowedDevice(o.owner_rows, o.owner_devices_off, s.data.key_id);
  if (!dev.ok) return false;
  const at = Date.parse(s.data.signed_at);
  if (at - o.now > OWNER_TURN_LIMITS.future_skew_ms) return false;
  if (o.now - o.askedAt > OWNER_TURN_LIMITS.permission_answer_ms) return false;
  if (at < o.askedAt - OWNER_TURN_LIMITS.future_skew_ms) return false;
  let bytes: Uint8Array;
  try {
    bytes = ownerTurnSigningBytes({
      kind: "permission_answer",
      owner_id: o.pinnedOwnerId.toLowerCase(),
      ai_id: o.aiId.toLowerCase(),
      conversation_id: o.conversationId.toLowerCase(),
      request_id: o.requestId,
      action_sha256: sha256Hex(
        Buffer.from(
          ownerPermissionActionText(o.action.toolName, o.action.inputJson, o.action.cwd),
          "utf8",
        ),
      ),
      decision: "allow",
      signed_at: s.data.signed_at,
      key_id: s.data.key_id,
    });
  } catch {
    return false;
  }
  return verifyEd25519(dev.device.public_key, bytes, s.data.sig);
}

export class OwnerPermissionOnce {
  constructor(private readonly store: Store) {
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS owner_perm_used (request_id TEXT PRIMARY KEY, at INTEGER NOT NULL)",
    );
  }
  take(requestId: string, now = Date.now()): boolean {
    const r = this.store.db
      .prepare("INSERT OR IGNORE INTO owner_perm_used (request_id, at) VALUES (?, ?)")
      .run(requestId, now);
    return r.changes === 1;
  }
}

export type DeviceRequest =
  | { ok: true; device: Omit<OwnerDevice, "added_epoch">; code: string; meta: OwnerDeviceMetadata }
  | {
      ok: false;
      reason: "not_a_request" | "bad_metadata" | "not_the_owner" | "bad_proof" | "too_old";
    };

export function ownerDeviceAllowedLine(name: string, code: string): string {
  return `Done. Messages you send from "${name}" (code ${code}) now reach this conversation as if you typed them.`;
}

export function ownerDeviceNotDoneLine(o: {
  outcome: "failed" | "not_opened" | "unanswered" | "busy" | "ended";
  shared: boolean;
  store: "ok" | "missing" | "damaged" | "rolled_back" | undefined;
}): string {
  if (o.outcome === "ended")
    return "Too late: that question had already closed, so your Allow was not saved. Ask again if you still want it.";
  if (o.outcome === "unanswered")
    return "The window on your computer closed without an answer, so nothing changed. Try again when you're at the computer.";
  if (o.outcome === "busy")
    return "Six approval windows were already shown this hour. Try again in a little while.";
  if (!o.shared) return "Share a conversation with this AI first, then try again.";
  if (o.store === "damaged" || o.store === "rolled_back")
    return "The list of who can use this AI on this computer needs fixing first. To see how, run baoboo access there.";
  return "The window on your computer did not open. Try again later.";
}

export function parseDeviceRequest(o: {
  metadata: unknown;
  pinnedOwnerId: string | null;
  aiId: string;
  sender: { id: string; type: string };
  now: number;
}): DeviceRequest {
  const md = o.metadata as { schema?: unknown } | null | undefined;
  if (!md || typeof md !== "object" || md.schema !== OWNER_DEVICE_SCHEMA)
    return { ok: false, reason: "not_a_request" };
  const p = OwnerDeviceMetadataSchema.safeParse(md);
  if (!p.success) return { ok: false, reason: "bad_metadata" };
  const pinned = o.pinnedOwnerId?.toLowerCase();
  if (!pinned || o.sender.type !== "human" || o.sender.id.toLowerCase() !== pinned)
    return { ok: false, reason: "not_the_owner" };
  const m = p.data;
  if (approverKeyId(m.public_key) !== m.key_id) return { ok: false, reason: "bad_metadata" };
  const at = Date.parse(m.signed_at);
  if (at - o.now > OWNER_TURN_LIMITS.future_skew_ms || o.now - at > OWNER_TURN_LIMITS.register_ms)
    return { ok: false, reason: "too_old" };
  const ok = verifyEd25519(
    m.public_key,
    ownerTurnSigningBytes({
      kind: "register",
      owner_id: pinned,
      ai_id: o.aiId.toLowerCase(),
      public_key: m.public_key,
      name: m.name,
      signed_at: m.signed_at,
      key_id: m.key_id,
    }),
    m.sig,
  );
  if (!ok) return { ok: false, reason: "bad_proof" };
  return {
    ok: true,
    device: { key_id: m.key_id, alg: "ed25519", public_key: m.public_key, name: m.name },
    code: ownerDeviceCode(m.key_id),
    meta: m,
  };
}

export type DeviceOffRequest =
  | { ok: true; key_id: string }
  | { ok: false; reason: "not_a_request" | "bad_metadata" | "not_the_owner" };

export function parseDeviceOffRequest(o: {
  metadata: unknown;
  pinnedOwnerId: string | null;
  sender: { id: string; type: string };
}): DeviceOffRequest {
  const md = o.metadata as { schema?: unknown } | null | undefined;
  if (!md || typeof md !== "object" || md.schema !== OWNER_DEVICE_OFF_SCHEMA)
    return { ok: false, reason: "not_a_request" };
  const p = OwnerDeviceOffMetadataSchema.safeParse(md);
  if (!p.success) return { ok: false, reason: "bad_metadata" };
  const pinned = o.pinnedOwnerId?.toLowerCase();
  if (!pinned || o.sender.type !== "human" || o.sender.id.toLowerCase() !== pinned)
    return { ok: false, reason: "not_the_owner" };
  return { ok: true, key_id: p.data.key_id };
}

export interface OwnerDeviceListing {
  key_id: string;
  name: string;
  code: string;
  on: boolean;
}

export function listOwnerDevices(view: GrantStoreView): OwnerDeviceListing[] {
  if (view.state !== "ok" || !view.effective) return [];
  const off = new Set(view.effective.owner_devices_off);
  const row = (view.effective.owner_rows ?? []).find((r) => r.kind === "owner_devices");
  if (row?.kind !== "owner_devices") return [];
  return row.devices.map((d) => ({
    key_id: d.key_id,
    name: d.name,
    code: ownerDeviceCode(d.key_id),
    on: !off.has(d.key_id),
  }));
}

export type OwnerDeviceOffResult =
  | { state: "removed" | "already"; device: OwnerDeviceListing }
  | { state: "not_listed" | "store_not_ok" | "failed" };

export function takeOwnerDeviceOff(
  store: GrantStore,
  key: DeviceKey,
  keyId: string,
  meta: Record<string, unknown>,
): OwnerDeviceOffResult {
  const view = store.read();
  if (view.state !== "ok") return { state: "store_not_ok" };
  const device = listOwnerDevices(view).find((d) => d.key_id === keyId);
  if (!device) return { state: "not_listed" };
  if (!device.on) return { state: "already", device };
  const r = store.narrow(key, { kind: "owner_device_off", key_id: keyId }, meta);
  return r.ok ? { state: "removed", device: { ...device, on: false } } : { state: "failed" };
}

export function ownerDeviceOffLine(r: OwnerDeviceOffResult): string {
  switch (r.state) {
    case "removed":
      return `Done. "${r.device.name}" (code ${r.device.code}) can no longer give this AI instructions as you.`;
    case "already":
      return `"${r.device.name}" (code ${r.device.code}) was already taken away, so nothing changed.`;
    case "not_listed":
      return "This computer has no such device of yours, so nothing changed.";
    case "store_not_ok":
      return "The list of who can use this AI on this computer needs fixing first, so nothing changed. To see how, run baoboo access there.";
    default:
      return "That did not work on this computer, so nothing changed. Try again in a moment.";
  }
}

export const bytesSha256 = (b: Uint8Array): string =>
  crypto.createHash("sha256").update(b).digest("hex");

const WAKE_KEY = (wakeId: string) => `ownerturn1.wake.${wakeId.toLowerCase()}`;

export function recordOwnerTurnWake(store: Store, wakeId: string, keyId: string): void {
  store.setKv(WAKE_KEY(wakeId), JSON.stringify({ key_id: keyId }));
}

export function ownerTurnWakeAllowed(
  view: {
    state: string;
    document?: { source?: unknown };
    effective?: { stopped: boolean; owner_rows?: OwnerRow[]; owner_devices_off?: string[] };
  },
  store: Store,
  wakeId: string | undefined,
): boolean {
  if (!wakeId) return false;
  const raw = store.getKv(WAKE_KEY(wakeId));
  if (!raw) return false;
  let keyId: unknown;
  try {
    keyId = (JSON.parse(raw) as { key_id?: unknown }).key_id;
  } catch {
    return false;
  }
  if (typeof keyId !== "string") return false;
  if (view.state !== "ok" || !view.document?.source || view.effective?.stopped !== false)
    return false;
  return allowedDevice(
    view.effective.owner_rows ?? [],
    view.effective.owner_devices_off ?? [],
    keyId,
  ).ok;
}
