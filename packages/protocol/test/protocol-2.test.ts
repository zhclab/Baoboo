// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GrantDocumentSchema,
  checkGrantSuccessor,
  describeGrantChanges,
  type GrantDocument,
} from "../src/session/grant.js";
import { applyGrantRevocations } from "../src/session/grant-revocations.js";
import {
  OwnerTurnMetadataSchema,
  ownerDeviceCode,
  ownerDeviceName,
  ownerPermissionActionText,
  ownerTurnSigningBytes,
} from "../src/session/owner-turn.js";
import { createHash } from "node:crypto";
import { MessageMetadataSchema } from "../src/messages.js";

const vector = JSON.parse(
  readFileSync(new URL("./fixtures/grant-v1.json", import.meta.url), "utf8"),
) as { document: unknown };
const v1 = GrantDocumentSchema.parse(vector.document);
const dev = (id: string, epoch = 2) => ({
  key_id: id.repeat(32).slice(0, 32),
  alg: "ed25519" as const,
  public_key: "A".repeat(43),
  name: "Zoe's MacBook",
  added_epoch: epoch,
});
const withDevices = (
  devices: ReturnType<typeof dev>[],
  over: Partial<GrantDocument> = {},
): Record<string, unknown> => ({
  ...v1,
  v: 2,
  epoch: 2,
  owner_rows: [
    { kind: "owner_devices", rev: 1, issued_at: v1.issued_at, issued_epoch: 2, devices },
  ],
  ...over,
});

describe("the owner_devices row", () => {
  it("is valid in version 2 only, sorted, each key once, at most 8, never an approval key", () => {
    expect(GrantDocumentSchema.safeParse(withDevices([dev("a")])).success).toBe(true);
    expect(GrantDocumentSchema.safeParse(withDevices([dev("a")], { v: 1 } as never)).success).toBe(
      false,
    );
    expect(GrantDocumentSchema.safeParse(withDevices([dev("b"), dev("a")])).success).toBe(false);
    expect(GrantDocumentSchema.safeParse(withDevices([dev("a"), dev("a")])).success).toBe(false);
    expect(GrantDocumentSchema.safeParse(withDevices([])).success).toBe(false);
    const nine = "0123456789"
      .split("")
      .slice(0, 9)
      .map((c) => dev(c));
    expect(GrantDocumentSchema.safeParse(withDevices(nine)).success).toBe(false);
    expect(GrantDocumentSchema.safeParse(withDevices(nine.slice(0, 8))).success).toBe(true);
    const asApprover = { ...dev("a"), key_id: v1.approvers[0]!.key_id };
    expect(GrantDocumentSchema.safeParse(withDevices([asApprover])).success).toBe(false);
    expect(
      GrantDocumentSchema.safeParse(withDevices([{ ...dev("a"), added_epoch: 3 }])).success,
    ).toBe(false);
  });

  it("a new device is a widening; a device that stays keeps its epoch; the version never goes down", () => {
    const one = GrantDocumentSchema.parse(withDevices([dev("a")]));
    const two = GrantDocumentSchema.parse({
      ...withDevices([dev("a"), dev("b", 3)]),
      epoch: 3,
      owner_rows: [
        {
          kind: "owner_devices",
          rev: 2,
          issued_at: v1.issued_at,
          issued_epoch: 3,
          devices: [dev("a"), dev("b", 3)],
        },
      ],
    });
    expect(checkGrantSuccessor(one, two)).toEqual([]);
    expect(describeGrantChanges(one, two)).toMatchObject([
      { kind: "owner_row_changed", widening: true },
    ]);
    const moved = GrantDocumentSchema.parse({
      ...withDevices([dev("a", 3)]),
      epoch: 3,
      owner_rows: [
        {
          kind: "owner_devices",
          rev: 2,
          issued_at: v1.issued_at,
          issued_epoch: 3,
          devices: [dev("a", 3)],
        },
      ],
    });
    expect(checkGrantSuccessor(one, moved)).toContain("owner_device_added_epoch");
    expect(checkGrantSuccessor(one, { ...v1, epoch: 3 } as GrantDocument)).toContain(
      "version_lowered",
    );
  });

  it("the log takes one device away (no window) and a stop keeps the list; nothing in the log can add one", () => {
    const d = GrantDocumentSchema.parse(withDevices([dev("a"), dev("b")]));
    const log = (entries: unknown[]) => ({
      v: 1,
      ai_id: d.ai_id,
      device_id: d.device_id,
      seq: entries.length,
      entries,
    });
    const at = v1.issued_at;
    const off = applyGrantRevocations(
      d,
      log([{ seq: 1, at, kind: "owner_device_off", key_id: dev("a").key_id }]),
    );
    expect(off).toMatchObject({ ok: true, owner_devices_off: [dev("a").key_id] });
    const stop = applyGrantRevocations(d, log([{ seq: 1, at, kind: "stop" }]));
    expect(stop).toMatchObject({
      ok: true,
      stopped: true,
      owner_rows: [{ kind: "owner_devices" }],
    });
    expect(
      applyGrantRevocations(
        d,
        log([{ seq: 1, at, kind: "owner_device_on", key_id: dev("c").key_id }]),
      ).ok,
    ).toBe(false);
  });
});

describe("the signed message", () => {
  it("the metadata passes the server's message check unchanged (an unknown schema), and is strict here", () => {
    const md = {
      schema: "baoboo/owner-turn@1",
      v: 1,
      key_id: "a".repeat(32),
      signed_at: "2026-11-18T12:00:00.000Z",
      sig: "A".repeat(85) + "A",
    };
    expect(MessageMetadataSchema.safeParse(md).success).toBe(true);
    expect(OwnerTurnMetadataSchema.safeParse(md).success).toBe(true);
    expect(OwnerTurnMetadataSchema.safeParse({ ...md, owner_id: "x" }).success).toBe(false);
  });
  it("turn, permission answer and registration bytes can never be taken for one another", () => {
    const common = {
      owner_id: "0193a5c2-7b1e-7000-8000-00000000a001",
      ai_id: "0193a5c2-7b1e-7000-8000-00000000a0a1",
      signed_at: "2026-11-18T12:00:00.000Z",
      key_id: "a".repeat(32),
    };
    const t = Buffer.from(
      ownerTurnSigningBytes({
        ...common,
        kind: "turn",
        conversation_id: common.ai_id,
        client_msg_id: common.ai_id,
        text_sha256: "0".repeat(64),
        attachments: [],
      }),
    ).toString();
    const p = Buffer.from(
      ownerTurnSigningBytes({
        ...common,
        kind: "permission_answer",
        conversation_id: common.ai_id,
        request_id: "r",
        action_sha256: "1".repeat(64),
        decision: "allow",
      }),
    ).toString();
    expect(t).toMatch(/^baoboo-owner-turn\/v1\n\{"ai_id"/);
    expect(t).toContain('"kind":"turn"');
    expect(p).toContain('"kind":"permission_answer"');
  });
  it("the code and the name", () => {
    expect(ownerDeviceCode("0001e240" + "0".repeat(24))).toBe("123 456");
    expect(() => ownerDeviceCode("xyz")).toThrow();
    expect(ownerDeviceName("  Zoe​'s\nMac  ")).toBe("Zoe'sMac");
    expect(ownerDeviceName("")).toBe("Baoboo app");
    expect(ownerDeviceName("x".repeat(100)).length).toBe(64);
  });
});

describe("the owner-turn waits are bounded by the deadline and read as 'busy, starts next'", () => {
  it("owner waits have distinct reasons; earlier messages wait in order; busy never uses the 60-minute bound", async () => {
    const { deliveryStateFromLegacy } = await import("../src/delivery/legacy.js");
    const { ON_COMPUTER_BOUNDS, deliverySentenceKey } = await import("../src/delivery/states.js");
    const { ASK_TRUTH_LINES } = await import("../src/delivery/ask-truth.js");
    const fold = (reason: string) =>
      deliveryStateFromLegacy({ type: "status", phase: "queued", reason, started: false } as never);
    expect(fold("owner_turn_busy")).toEqual({ state: "on_computer", reason: "owner_turn_busy" });
    expect(fold("owner_turn_terminal")).toEqual({
      state: "on_computer",
      reason: "owner_turn_busy",
    });
    expect(fold("owner_turn_codex_open")).toEqual({
      state: "on_computer",
      reason: "host_session_open",
    });
    expect(fold("owner_turn_two_windows")).toEqual({ state: "on_computer", reason: "will_start" });
    expect(fold("earlier_message")).toEqual({ state: "on_computer", reason: "earlier_message" });
    expect(fold("busy")).toEqual({ state: "on_computer", reason: "session_busy" });
    expect(ON_COMPUTER_BOUNDS.owner_turn_busy).toEqual(ON_COMPUTER_BOUNDS.earlier_message);
    expect(ON_COMPUTER_BOUNDS.owner_turn_busy).not.toContain("session_busy_ms");
    expect(deliverySentenceKey("on_computer", "owner_turn_busy")).toBe("on_computer.busy");
    expect(ASK_TRUTH_LINES["on_computer.owner_turn_busy"]!.asker).toBe(
      "{name} is busy. Yours is in line.",
    );
    expect(ASK_TRUTH_LINES["on_computer.owner_turn_busy"]!.owner).toBe(
      "Your message is waiting for the shared conversation to become free.",
    );
    expect(ASK_TRUTH_LINES["on_computer.earlier_message"]!.asker).toBe(
      "Your message is waiting behind an earlier one.",
    );
  });
});

describe("the signed permission action names its folder", () => {
  const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
  const INPUT = '{"command":"rm -rf build"}';
  it("tool, input and the folder, one line each; a card with no folder signs an empty one", () => {
    expect(ownerPermissionActionText("Bash", INPUT, "/work/project")).toBe(
      'Bash\n{"command":"rm -rf build"}\ncwd:/work/project',
    );
    expect(sha(ownerPermissionActionText("Bash", INPUT, "/work/project"))).toBe(
      "3997c07e3158f607426d85a4ba7e729e2a833ad544a14716bec1091baf43ea15",
    );
    expect(sha(ownerPermissionActionText("Bash", INPUT, null))).toBe(
      "b2befadebab9ecf39417dfe2504908935126d40d866f8835b3a1ab822bd4f4e0",
    );
    expect(ownerPermissionActionText("Bash", INPUT, undefined)).toBe(
      ownerPermissionActionText("Bash", INPUT, ""),
    );
  });
  it("another folder is another action; a folder with a line break is refused", () => {
    expect(ownerPermissionActionText("Bash", INPUT, "/a")).not.toBe(
      ownerPermissionActionText("Bash", INPUT, "/b"),
    );
    expect(() => ownerPermissionActionText("Bash", INPUT, "/a\ncwd:/b")).toThrow();
    expect(() => ownerPermissionActionText("Bash", INPUT, "/a\r")).toThrow();
  });
});
