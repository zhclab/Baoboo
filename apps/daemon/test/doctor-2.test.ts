// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ApiError } from "../src/api/errors.js";
import { checkPairing, type DoctorDeps } from "../src/commands/doctor.js";
import { CONNECT_SAME_AI } from "../src/core/reconnect.js";

const config = {
  agents: [{ handle: "11112222", actor_id: "a", device_id: "d", driver: "claude-code" }],
} as never;

async function check(code: string, fromServer = true) {
  const d = {
    authenticate: async () => {
      throw new ApiError({
        code,
        message: "x",
        retryable: false,
        status: 401,
        fromServer,
      } as never);
    },
    daemonRunning: () => false,
    serviceInstalled: () => false,
  } as unknown as DoctorDeps;
  const out = await checkPairing(d, config, true);
  return {
    pairing: out.find((c) => c.id === "pairing")!,
    run: out.find((c) => c.id === "daemon")!,
  };
}

describe("doctor on a computer the server refuses", () => {
  it.each(["device_revoked", "not_found"])(
    "%s: removed, the way back to the same AI, and no advice to start Baoboo",
    async (code) => {
      const { pairing, run } = await check(code);
      expect(pairing.level).toBe("problem");
      expect(pairing.title).toContain("no longer accepts this computer");
      expect(pairing.fix).toContain(CONNECT_SAME_AI);
      expect(pairing.fix).not.toContain("Wait a few minutes");
      expect(run.title).toContain("offline");
      expect(run.fix).toBeUndefined();
    },
  );

  it("device_not_confirmed: says to confirm it, not to wait or to start Baoboo", async () => {
    const { pairing, run } = await check("device_not_confirmed");
    expect(pairing.title).toContain("waiting for you to confirm this computer");
    expect(pairing.fix).toContain("Confirm it on your AI's page");
    expect(pairing.fix).not.toContain("Wait a few minutes");
    expect(run.fix).toBeUndefined();
  });

  it("forbidden (the owner's account is inactive): never says removed or deleted, never offers to take the AI off", async () => {
    const { pairing, run } = await check("forbidden");
    expect(pairing.level).toBe("problem");
    expect(pairing.detail).toContain("account");
    expect(JSON.stringify(pairing)).not.toMatch(/removed|deleted|ai remove/);
    expect(run.fix).toBeUndefined();
  });

  it("unauthenticated: check again, and the way back if it stays", async () => {
    const { pairing, run } = await check("unauthenticated");
    expect(pairing.fix).toContain("baoboo doctor");
    expect(pairing.fix).toContain(CONNECT_SAME_AI);
    expect(run.fix).toBe("baoboo run");
  });

  it("a proxy's page is not the server's answer: nothing is called removed", async () => {
    for (const code of ["not_found", "unauthenticated"]) {
      const { pairing, run } = await check(code, false);
      expect(pairing.title).toContain("could not confirm the connection");
      expect(pairing.fix).toContain("Wait a few minutes");
      expect(run.fix).toBe("baoboo run");
    }
  });
});
