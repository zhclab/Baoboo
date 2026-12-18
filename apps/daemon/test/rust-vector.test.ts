// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ownerTurnSigningBytes } from "@baoboo/protocol";
import { verifyOwnerTurn } from "../src/session-bind/owner-turn.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const VECTOR = path.join(here, "../../desktop/src-tauri/tests/owner-turn-sig.txt");
const seed = Buffer.from([...Array(32).keys()]);
const key = crypto.createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]),
  format: "der",
  type: "pkcs8",
});
const pub = Buffer.from(crypto.createPublicKey(key).export({ format: "jwk" }).x!, "base64url");
const keyId = crypto.createHash("sha256").update(pub).digest("hex").slice(0, 32);

describe("the Rust signer and the daemon agree on the bytes", () => {
  it("the vector", () => {
    const text = "add this line to notes.txt";
    const body = {
      kind: "turn" as const,
      owner_id: "0193a5c2-7b1e-7000-8000-00000000a001",
      ai_id: "0193a5c2-7b1e-7000-8000-00000000a0a1",
      conversation_id: "0193a5c2-7b1e-7000-8000-0000000c0001",
      client_msg_id: "0193a5c2-7b1e-7000-8000-00000000d001",
      text_sha256: crypto.createHash("sha256").update(text).digest("hex"),
      attachments: ["ab".repeat(32)],
      signed_at: "2026-11-24T12:00:00.000Z",
      key_id: keyId,
    };
    const sig = crypto
      .sign(null, Buffer.from(ownerTurnSigningBytes(body)), key)
      .toString("base64url");
    if (process.env.OWNERTURN1_WRITE_VECTOR === "1") fs.writeFileSync(VECTOR, sig);
    expect(fs.readFileSync(VECTOR, "utf8")).toBe(sig);
    const v = verifyOwnerTurn({
      pinnedOwnerId: body.owner_id,
      aiId: body.ai_id,
      conversationId: body.conversation_id,
      message: {
        sender: { id: body.owner_id, type: "human" },
        client_msg_id: body.client_msg_id,
        content: text,
        metadata: {
          schema: "baoboo/owner-turn@1",
          v: 1,
          key_id: keyId,
          signed_at: body.signed_at,
          sig,
        },
        attachments: [{}],
      },
      attachmentSha256: ["ab".repeat(32)],
      grants: {
        state: "ok",
        owner_id: body.owner_id,
        ai_id: body.ai_id,
        owner_rows: [
          {
            kind: "owner_devices",
            rev: 1,
            issued_at: "2026-11-24T11:00:00.000Z",
            issued_epoch: 2,
            devices: [
              {
                key_id: keyId,
                alg: "ed25519",
                public_key: pub.toString("base64url"),
                name: "Mac",
                added_epoch: 2,
              },
            ],
          },
        ],
        owner_devices_off: [],
        sharing: true,
      },
      sourceSwitched: false,
      killed: false,
      now: Date.parse(body.signed_at) + 1000,
    });
    expect(v.verified).toBe(true);
  });
});
