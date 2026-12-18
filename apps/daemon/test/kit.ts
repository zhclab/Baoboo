// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { v7 as uuidv7 } from "uuid";
import { ownerTurnSigningBytes, type OwnerRow, type OwnerSignedBody } from "@baoboo/protocol";
import type { OwnerTurnFacts } from "../src/session-bind/owner-turn.js";

export interface TestDevice {
  keyId: string;
  publicKey: string;
  name: string;
  sign(body: OwnerSignedBody): string;
}

export function makeDevice(name = "Zoe's MacBook"): TestDevice {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  const publicKeyB64 = raw.toString("base64url");
  const keyId = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 32);
  return {
    keyId,
    publicKey: publicKeyB64,
    name,
    sign: (body) =>
      crypto.sign(null, Buffer.from(ownerTurnSigningBytes(body)), privateKey).toString("base64url"),
  };
}

export const sha = (s: string | Uint8Array): string =>
  crypto
    .createHash("sha256")
    .update(typeof s === "string" ? Buffer.from(s, "utf8") : s)
    .digest("hex");

export function devicesRow(devices: TestDevice[], epoch = 2): OwnerRow {
  return {
    kind: "owner_devices",
    rev: 1,
    issued_at: "2026-11-18T10:00:00.000Z",
    issued_epoch: epoch,
    devices: [...devices]
      .sort((a, b) => (a.keyId < b.keyId ? -1 : 1))
      .map((d) => ({
        key_id: d.keyId,
        alg: "ed25519" as const,
        public_key: d.publicKey,
        name: d.name,
        added_epoch: epoch,
      })),
  };
}

export const OWNER = "0193a5c2-7b1e-7000-8000-00000000a001";
export const AI = "0193a5c2-7b1e-7000-8000-00000000a0a1";
export const CHAT = "0193a5c2-7b1e-7000-8000-0000000c0001";
export const OTHER_CHAT = "0193a5c2-7b1e-7000-8000-0000000c0002";
export const FRIEND = "0193a5c2-7b1e-7000-8000-00000000b001";
export const NOW = Date.parse("2026-11-18T12:00:00.000Z");

export function signedTurn(
  dev: TestDevice,
  o: {
    text?: string;
    files?: Uint8Array[];
    chat?: string;
    ai?: string;
    owner?: string;
    clientMsgId?: string;
    signedAt?: string;
  } = {},
): { metadata: Record<string, unknown>; clientMsgId: string; text: string; files: Uint8Array[] } {
  const text = o.text ?? "add this line to notes.txt";
  const files = o.files ?? [];
  const clientMsgId = o.clientMsgId ?? uuidv7();
  const signedAt = o.signedAt ?? new Date(NOW - 1000).toISOString();
  const sig = dev.sign({
    kind: "turn",
    owner_id: (o.owner ?? OWNER).toLowerCase(),
    ai_id: (o.ai ?? AI).toLowerCase(),
    conversation_id: (o.chat ?? CHAT).toLowerCase(),
    client_msg_id: clientMsgId,
    text_sha256: sha(text),
    attachments: files.map((f) => sha(f)),
    signed_at: signedAt,
    key_id: dev.keyId,
  });
  return {
    metadata: { schema: "baoboo/owner-turn@1", v: 1, key_id: dev.keyId, signed_at: signedAt, sig },
    clientMsgId,
    text,
    files,
  };
}

export function factsFor(
  t: ReturnType<typeof signedTurn>,
  devices: TestDevice[],
  over: Omit<Partial<OwnerTurnFacts>, "message"> & {
    message?: Partial<OwnerTurnFacts["message"]>;
  } = {},
): OwnerTurnFacts {
  const { message, ...rest } = over;
  return {
    pinnedOwnerId: OWNER,
    aiId: AI,
    conversationId: CHAT,
    originHumanId: null,
    attachmentSha256: t.files.map((f) => sha(f)),
    grants: {
      state: "ok",
      owner_id: OWNER,
      ai_id: AI,
      owner_rows: [devicesRow(devices)],
      owner_devices_off: [],
      sharing: true,
    },
    sourceSwitched: false,
    killed: false,
    now: NOW,
    ...rest,
    message: {
      sender: { id: OWNER, type: "human" },
      client_msg_id: t.clientMsgId,
      content: t.text,
      metadata: t.metadata,
      edited_at: null,
      revoked_at: null,
      attachments: t.files.map(() => ({})),
      ...message,
    },
  };
}
