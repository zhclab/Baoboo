// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { decideAdapterPolicy } from "../src/adapters/policy.js";
import { PRESETS, parseSpec } from "../src/adapters/presets/index.js";
import type { SandboxAvailability } from "../src/headless/sandbox.js";

const NONE: SandboxAvailability = { platform: "win32", seatbelt: false, bwrap: false };
const MAC_NO_SEATBELT: SandboxAvailability = { platform: "darwin", seatbelt: false, bwrap: false };
const MAC: SandboxAvailability = { platform: "darwin", seatbelt: true, bwrap: false };
const agy = PRESETS.find((p) => p.name === "agy")!;
const canAsk = parseSpec({
  name: "t",
  bin: "t",
  mcp: { mode: "none" },
  sandbox: { strategy: "outer" },
  policies: { readonly: { args: ["--plan"] }, confirm: { via: "approve_tool", args: ["--ask"] } },
});

describe("adapter runs with no outer sandbox on this computer", () => {
  it.each([
    ["Windows", NONE],
    ["a Mac without sandbox-exec", MAC_NO_SEATBELT],
  ])("a friend's agy run on %s is refused, not run read-only and unconfined", (_n, avail) => {
    expect(agy.sandbox.strategy).toBe("outer");
    const d = decideAdapterPolicy({
      spec: agy,
      confine: true,
      requested: "readonly",
      avail,
      strictConfinement: true,
    });
    expect(d.refuse).toMatch(/^sandbox_unavailable/);
  });
  it("with the outer sandbox it runs confined as before", () => {
    const d = decideAdapterPolicy({
      spec: agy,
      confine: true,
      requested: "readonly",
      avail: MAC,
      strictConfinement: true,
    });
    expect(d.refuse).toBeUndefined();
    expect(d.sandbox).toBe("seatbelt");
  });
  it("a CLI that asks the owner before every action falls back to confirm (the documented fallback)", () => {
    const d = decideAdapterPolicy({
      spec: canAsk,
      confine: true,
      requested: "allow",
      avail: NONE,
      strictConfinement: true,
    });
    expect(d.refuse).toBeUndefined();
    expect(d.effectiveExecPolicy).toBe("confirm");
  });
  it("an owner-side legacy run keeps today's behaviour", () => {
    const d = decideAdapterPolicy({ spec: agy, confine: true, requested: "readonly", avail: NONE });
    expect(d.refuse).toBeUndefined();
  });
});

describe("the no-outer-sandbox fact survives any policy rule", () => {
  const askOrRefuse = (d: ReturnType<typeof decideAdapterPolicy>) =>
    d.refuse !== undefined || (d.effectiveExecPolicy === "confirm" && d.sandbox === "none");
  it.each(["readonly", "allow", "confirm"] as const)(
    "requested %s, a CLI that can ask, no sandbox: asks or is refused",
    (requested) => {
      for (const avail of [NONE, MAC_NO_SEATBELT])
        expect(
          askOrRefuse(
            decideAdapterPolicy({
              spec: canAsk,
              confine: true,
              requested,
              avail,
              strictConfinement: true,
            }),
          ),
        ).toBe(true);
    },
  );
  it("a read-only request to a CLI that can ask is refused, and the refusal does not say it cannot ask", () => {
    const d = decideAdapterPolicy({
      spec: canAsk,
      confine: true,
      requested: "readonly",
      avail: NONE,
      strictConfinement: true,
    });
    expect(d.refuse).toMatch(/^sandbox_unavailable: .* cannot be confined on this computer\./);
    expect(d.refuse).not.toMatch(/cannot ask/);
  });
  it.each([
    ["a CLI that can ask", "canAsk"],
    ["agy", "agy"],
  ] as const)(
    "INT16: a refused read-only request (%s) says read-only would still read the owner's files",
    (_n, which) => {
      const d = decideAdapterPolicy({
        spec: which === "agy" ? agy : canAsk,
        confine: true,
        requested: "readonly",
        avail: NONE,
        strictConfinement: true,
      });
      expect(d.refuse).toMatch(/^sandbox_unavailable: /);
      expect(d.refuse).toMatch(/read-only run .*could still read every file of its owner/);
      expect(d.refuse).toMatch(/so it is not started$/);
    },
  );
  it("a refused allow request does not talk about read-only", () => {
    const d = decideAdapterPolicy({
      spec: agy,
      confine: true,
      requested: "allow",
      avail: NONE,
      strictConfinement: true,
    });
    expect(d.refuse).toMatch(/^sandbox_unavailable: /);
    expect(d.refuse).not.toMatch(/read-only/);
  });
  it.each(["readonly", "allow", "confirm"] as const)(
    "requested %s, agy, no sandbox: refused",
    (requested) => {
      for (const avail of [NONE, MAC_NO_SEATBELT])
        expect(
          decideAdapterPolicy({
            spec: agy,
            confine: true,
            requested,
            avail,
            strictConfinement: true,
          }).refuse,
        ).toMatch(/^sandbox_unavailable/);
    },
  );
});
