// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { headlessProbe, measuredSignIn } from "../src/core/readiness.js";

const probe = (signedIn: () => Promise<"yes" | "no" | "unknown">) =>
  headlessProbe({
    kind: "claude",
    bin: () => "/x/claude",
    version: async () => "2.1.330",
    measured: ["2.1.330"],
    signedIn,
  });

describe("Claude Code's sign-in is measured, not inferred from a run", () => {
  it("a fresh computer that is signed in is ok at once; a signed-out one says signed_out; an unreadable answer stays unknown", async () => {
    const mk = (s: "ok" | "no_stored_login" | "env_credential" | "unknown") =>
      probe(
        measuredSignIn(
          async () => s,
          () => "unknown",
        ),
      );
    expect(await mk("ok")()).toBe("ok");
    expect(await mk("no_stored_login")()).toBe("signed_out");
    expect(await mk("env_credential")()).toBe("signed_out");
    expect(await mk("unknown")()).toBe("unknown");
  });
  it("an answer the check cannot give falls back to the last run, and a throw is unknown", async () => {
    expect(
      await measuredSignIn(
        async () => "unknown",
        () => "yes",
      )(),
    ).toBe("yes");
    expect(
      await measuredSignIn(
        async () => {
          throw new Error("x");
        },
        () => "unknown",
      )(),
    ).toBe("unknown");
  });
  it("the owner's sign-in shows within the retry time, a signed-in answer is kept longer", async () => {
    let clock = 0;
    let state: "ok" | "no_stored_login" = "no_stored_login";
    let calls = 0;
    const s = measuredSignIn(
      async () => (calls++, state),
      () => "unknown",
      { now: () => clock },
    );
    expect(await s()).toBe("no");
    state = "ok";
    clock += 5_000;
    expect(await s()).toBe("no");
    clock += 15_000;
    expect(await s()).toBe("yes");
    clock += 60_000;
    expect(await s()).toBe("yes");
    expect(calls).toBe(2);
  });
});
