// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  knownPermissionMode,
  OnecmdHostContextSchema,
  onecmdReserveMessage,
  onecmdStopMessage,
} from "../src/index.js";
import { ONECMD_COMPUTER_ROUTES as C } from "../src/onecmd-http.js";

const ticket = "ONE-0123-4567-89AB-CDEF-GHJK-MNPQ-RS";
const publicKey = Buffer.alloc(32, 9).toString("base64url");
const signature = Buffer.alloc(64, 9).toString("base64url");

describe("one line given to Claude: signed from the first word", () => {
  it("each message says what it is for, which line and which key", () => {
    expect(JSON.parse(onecmdReserveMessage(ticket, publicKey))).toEqual([
      "baoboo/onecmd/reserve/v1",
      ticket,
      publicKey,
    ]);
    expect(JSON.parse(onecmdStopMessage(ticket, publicKey, "folder_home"))).toEqual([
      "baoboo/onecmd/stop/v1",
      ticket,
      publicKey,
      "folder_home",
    ]);
  });

  it("signs only the one spelling of a ticket", () => {
    for (const other of [ticket.toLowerCase(), ticket.replace(/-/g, ""), ticket.replace("0", "O")])
      expect(() => onecmdReserveMessage(other, publicKey), other).toThrow();
  });

  it("the routes take no unsigned reserve and no unsigned stop", () => {
    const reserve = { v: 1, ticket, publicKey, signature };
    const stop = { ...reserve, stop: "folder_home" };
    for (const [route, body] of [
      [C.onecmd_computer_reserve, reserve],
      [C.onecmd_computer_stop, stop],
    ] as const) {
      expect(route.body.safeParse(body).success).toBe(true);
      for (const missing of ["publicKey", "signature"])
        expect(route.body.safeParse({ ...body, [missing]: undefined }).success).toBe(false);
    }
  });

  it("the first answer names the account only; an AI's name in it is refused", () => {
    const id = (n: number) => `0193a5c2-7b1e-7000-8000-00000000000${n}`;
    const context = {
      reservation: {
        v: 1,
        actorId: id(1),
        deviceId: id(2),
        ownerActorId: id(3),
        nonce: publicKey,
        expiresAt: "2026-12-22T10:00:00.000Z",
      },
      owner: { id: id(3), display_name: "Alice", handle: "12345678" },
    };
    expect(OnecmdHostContextSchema.safeParse(context).error).toBeUndefined();
    const withAi = { ...context, ai: { display_name: "Tester" } };
    expect(OnecmdHostContextSchema.safeParse(withAi).success).toBe(false);
  });
});

describe("knownPermissionMode", () => {
  it("knows each app's own modes and nothing else", () => {
    for (const host of ["claude-code", "claude-desktop"]) {
      for (const mode of ["default", "plan", "acceptEdits", "auto", "bypassPermissions", "dontAsk"])
        expect(knownPermissionMode(host, mode), mode).toBe(true);
      for (const mode of [null, undefined, "", "Default", "newMode", "constructor", "read-only"])
        expect(knownPermissionMode(host, mode), String(mode)).toBe(false);
    }
    expect(knownPermissionMode("codex", "read-only")).toBe(true);
    expect(knownPermissionMode("codex", "default")).toBe(false);
    expect(knownPermissionMode(null, "default")).toBe(false);
  });
});
