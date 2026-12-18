// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ownerPermissionActionText } from "@baoboo/protocol";
import { heldCard, heldReleaseAllowed } from "../src/session-bind/held-release.js";
import { AI, CHAT, NOW, OWNER, devicesRow, makeDevice, sha } from "./kit.js";

const dev = makeDevice();
const rows = [devicesRow([dev])];
const HELD = {
  kind: "secret" as const,
  detail: "a password or key",
  file_path: null,
  conversation_id: CHAT,
  created_at: new Date(NOW - 120_000).toISOString(),
};
const sign = (requestId: string, signedAt: string, card = heldCard(HELD), d = dev) => ({
  key_id: d.keyId,
  signed_at: signedAt,
  sig: d.sign({
    kind: "permission_answer",
    owner_id: OWNER,
    ai_id: AI,
    conversation_id: CHAT,
    request_id: requestId,
    action_sha256: sha(ownerPermissionActionText(card.tool_name, card.input_preview, null)),
    decision: "allow",
    signed_at: signedAt,
    key_id: d.keyId,
  }),
});
const ask = (o: Partial<Parameters<typeof heldReleaseAllowed>[0]> = {}) =>
  heldReleaseAllowed({
    held: HELD,
    requestId: "req-1",
    decision: "allow",
    signature: sign("req-1", new Date(NOW - 30_000).toISOString()),
    pinnedOwnerId: OWNER,
    aiId: AI,
    owner_rows: rows,
    owner_devices_off: [],
    now: NOW,
    ...o,
  });

describe("heldReleaseAllowed", () => {
  it("a signed allow over this card releases it", () => expect(ask()).toBe(true));
  it("the server's word alone (no signature, or a malformed one) never does", () => {
    expect(ask({ signature: undefined })).toBe(false);
    expect(
      ask({ signature: { key_id: dev.keyId, signed_at: new Date(NOW).toISOString(), sig: "x" } }),
    ).toBe(false);
  });
  it("a signature for another request, another card, another device, another owner, or a deny does not", () => {
    expect(ask({ requestId: "req-2" })).toBe(false);
    const file = {
      ...HELD,
      kind: "file" as const,
      file_path: "/home/o/.ssh/id_ed25519",
      detail: "file",
    };
    expect(ask({ held: file })).toBe(false);
    expect(
      ask({
        signature: sign(
          "req-1",
          new Date(NOW - 30_000).toISOString(),
          heldCard(HELD),
          makeDevice("other"),
        ),
      }),
    ).toBe(false);
    expect(ask({ pinnedOwnerId: AI })).toBe(false);
    expect(ask({ pinnedOwnerId: null })).toBe(false);
    expect(ask({ decision: "deny" })).toBe(false);
    expect(ask({ owner_devices_off: [dev.keyId] })).toBe(false);
  });
  it("signed before the item was held, or too long ago, does not", () => {
    expect(ask({ signature: sign("req-1", new Date(NOW - 600_000).toISOString()) })).toBe(false);
    expect(
      ask({
        signature: sign("req-1", new Date(NOW - 30_000).toISOString()),
        now: NOW + 11 * 60_000,
      }),
    ).toBe(false);
  });
  it("a notice releases nothing, so it needs no signature", () => {
    expect(ask({ held: { ...HELD, kind: "notice" }, signature: undefined })).toBe(true);
  });
});
