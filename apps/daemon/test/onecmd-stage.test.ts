// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it, vi } from "vitest";
import {
  onecmdCue,
  onecmdStageMessage,
  onecmdStatusMessage,
  onecmdTarget,
  type OnecmdProposal,
  type OnecmdReservation,
} from "@baoboo/protocol";
import {
  readOnecmdResultLocally,
  stageOnecmdLocally,
  type OnecmdLocalTransport,
} from "../src/commands/onecmd-stage.js";
import { ApiError } from "../src/api/errors.js";

const id = (n: number) => "00000000-0000-7000-8000-" + n.toString().padStart(12, "0");
const now = Date.parse("2030-01-01T00:00:00Z");
const nonce = Buffer.alloc(32, 22).toString("base64url");
const cueNonce = Buffer.alloc(32, 23).toString("base64url");
const ticket = "synthetic test input only";
const reservation: OnecmdReservation = {
  v: 1,
  actorId: id(1),
  deviceId: id(2),
  ownerActorId: id(3),
  nonce,
  expiresAt: new Date(now + 30_000).toISOString(),
};
const proposal: OnecmdProposal = {
  requestId: id(4),
  publicKey: Buffer.alloc(32, 24).toString("base64url"),
  computerName: "Test Mac",
  host: "claude-code",
  label: "Test thread",
  folder: "Test folder",
  permissionMode: null,
  clientVersion: "0.3.2",
  threadCommitment: "d".repeat(64),
};
const t = onecmdTarget(reservation, proposal);

function fixture() {
  const calls: string[] = [];
  const persisted = vi.fn(async (r, p) => {
    calls.push("persist");
    expect(r).toEqual(reservation);
    expect(p).toEqual(proposal);
  });
  const signLocal = vi.fn(async () => {
    calls.push("sign");
    return "fixture signature";
  });
  const transport = {
    reserve: vi.fn(async () => {
      calls.push("reserve");
      return {
        reservation,
        owner: { id: reservation.ownerActorId, handle: "test", display_name: "Test" },
      };
    }),
    stage: vi.fn(async () => {
      calls.push("stage");
      return {
        ...t,
        cueNonce,
        checkCode: await onecmdCue(reservation, proposal, cueNonce),
        expiresAt: reservation.expiresAt,
      };
    }),
    result: vi.fn<OnecmdLocalTransport["result"]>(async () => undefined),
  };
  return {
    calls,
    transport,
    signLocal,
    input: {
      ticket,
      locallyConfirmedOwnerId: reservation.ownerActorId,
      proposal,
      transport,
      persistPinnedLocalThread: persisted,
      signLocal,
      now: () => now,
    },
  };
}

describe("CLI pending conversation", () => {
  it("receives the exact reservation before persisting and signing; stage returns without a confirmation wait", async () => {
    const f = fixture();
    const result = await stageOnecmdLocally(f.input);
    expect(f.calls).toEqual(["reserve", "persist", "sign", "stage"]);
    expect(f.signLocal).toHaveBeenCalledWith(onecmdStageMessage(reservation, proposal));
    expect(result).toEqual({
      target: t,
      checkCode: await onecmdCue(reservation, proposal, cueNonce),
    });
    expect(f.transport.result).not.toHaveBeenCalled();
  });

  it("persists and signs the visible fallback before staging a blank computer name", async () => {
    const f = fixture();
    const input = { ...proposal, computerName: " \u00a0\u200b " };
    const expected = { ...proposal, computerName: "Unnamed computer" };
    const checkCode = await onecmdCue(reservation, expected, cueNonce);
    f.input.persistPinnedLocalThread.mockImplementationOnce(async () => {
      f.calls.push("persist");
    });
    f.transport.stage.mockImplementationOnce(async () => {
      f.calls.push("stage");
      return { ...t, cueNonce, checkCode, expiresAt: reservation.expiresAt };
    });
    expect(await stageOnecmdLocally({ ...f.input, proposal: input })).toEqual({
      target: t,
      checkCode,
    });
    expect(f.calls).toEqual(["reserve", "persist", "sign", "stage"]);
    expect(f.input.persistPinnedLocalThread).toHaveBeenCalledWith(reservation, expected);
    expect(f.signLocal).toHaveBeenCalledWith(onecmdStageMessage(reservation, expected));
    expect(f.transport.stage).toHaveBeenCalledWith(
      ticket,
      reservation,
      expected,
      "fixture signature",
    );
    expect(f.transport.result).not.toHaveBeenCalled();
  });

  it("does not sign or stage after refusing an owner comparison or losing local persistence", async () => {
    const f = fixture();
    await expect(
      stageOnecmdLocally({ ...f.input, locallyConfirmedOwnerId: id(9) }),
    ).rejects.toThrow();
    f.input.persistPinnedLocalThread.mockRejectedValueOnce(new Error("not saved"));
    await expect(stageOnecmdLocally(f.input)).rejects.toThrow("not saved");
    expect(f.signLocal).not.toHaveBeenCalled();
    expect(f.transport.stage).not.toHaveBeenCalled();
  });

  it("does not return a cue for a mismatched proposal or a different cue", async () => {
    const f = fixture();
    const got = await f.transport.stage();
    f.transport.stage.mockResolvedValueOnce({ ...got, threadCommitment: "e".repeat(64) });
    await expect(stageOnecmdLocally(f.input)).rejects.toThrow();
    f.transport.stage.mockResolvedValueOnce({ ...got, checkCode: "abcd:0000" });
    await expect(stageOnecmdLocally(f.input)).rejects.toThrow();
  });

  it("reads one exact result without a second stage; old, missing and newer targets remain unknown", async () => {
    const f = fixture();
    const staged = await stageOnecmdLocally(f.input);
    const expiresAt = new Date(now + 1).toISOString();
    const receipt = {
      ...t,
      checkCode: staged.checkCode,
      v: 1,
      boundAt: new Date(now).toISOString(),
      expiresAt,
      bindingGeneration: id(10),
    };
    const query = {
      ...staged,
      ticket,
      transport: f.transport,
      signLocal: f.signLocal,
      now: () => now,
    };
    f.transport.result.mockResolvedValueOnce({ state: "shared", commit: receipt });
    expect(await readOnecmdResultLocally(query)).toEqual(receipt);
    expect(f.signLocal).toHaveBeenLastCalledWith(onecmdStatusMessage(t));
    const old = { ...receipt, expiresAt: receipt.boundAt };
    f.transport.result.mockResolvedValueOnce({ state: "shared", commit: old });
    expect(await readOnecmdResultLocally(query)).toEqual(old);
    for (const item of [
      undefined,
      { ...receipt, requestId: id(7) },
      { ...receipt, checkCode: "0000:0000" },
    ]) {
      f.transport.result.mockResolvedValueOnce(item && { state: "shared", commit: item });
      expect(await readOnecmdResultLocally(query)).toBeUndefined();
    }
    for (const state of ["waiting", "canceled"] as const) {
      f.transport.result.mockResolvedValueOnce({ state });
      expect(await readOnecmdResultLocally(query)).toBe(state);
    }
    f.transport.result.mockRejectedValueOnce(
      new ApiError({
        status: 404,
        code: "not_found",
        message: "no",
        retryable: false,
        fromServer: true,
      }),
    );
    expect(await readOnecmdResultLocally(query)).toBe("gone");
    expect(f.transport.stage).toHaveBeenCalledTimes(1);
  });
  it("leaves a lost or bounded reply unknown and makes no automatic retry", async () => {
    const f = fixture();
    const staged = await stageOnecmdLocally(f.input);
    const q = { ...staged, ticket, transport: f.transport, signLocal: f.signLocal, now: () => now };
    f.transport.result.mockRejectedValueOnce(new Error("no response"));
    expect(await readOnecmdResultLocally(q)).toBeUndefined();
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      f.transport.result.mockImplementationOnce(async (_ticket, _target, _signature, s) => {
        signal = s;
        return await new Promise(() => {});
      });
      const result = readOnecmdResultLocally(q);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await result).toBeUndefined();
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(f.transport.result).toHaveBeenCalledTimes(2);
    expect(f.transport.stage).toHaveBeenCalledTimes(1);
  });
});
