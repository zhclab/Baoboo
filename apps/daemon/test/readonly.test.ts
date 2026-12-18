// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { decideAdapterPolicy } from "../src/adapters/policy.js";
import { parseSpec } from "../src/adapters/presets/index.js";
import { chooseSandbox, type SandboxAvailability } from "../src/headless/sandbox.js";

const bare: SandboxAvailability = { platform: "linux", seatbelt: false, bwrap: false };
const withBwrap: SandboxAvailability = { platform: "linux", seatbelt: false, bwrap: true };

describe("read-only without a sandbox", () => {
  it("Claude Code: refused with a plain reason, never run as confirm", () => {
    const d = chooseSandbox({ cli: "claude", confine: true, execPolicy: "readonly", avail: bare });
    expect(d.refuse).toMatch(/^readonly_unavailable: /);
    expect(d.refuse).toMatch(/read-only/);
    expect(d.effectiveExecPolicy).toBe("readonly");
  });
  it("unchanged: with a sandbox read-only runs; allow and confirm still fall back to confirm without one", () => {
    expect(
      chooseSandbox({ cli: "claude", confine: true, execPolicy: "readonly", avail: withBwrap }),
    ).toMatchObject({ kind: "claude-builtin", effectiveExecPolicy: "readonly" });
    for (const p of ["allow", "confirm"] as const) {
      const d = chooseSandbox({ cli: "claude", confine: true, execPolicy: p, avail: bare });
      expect(d).toMatchObject({ effectiveExecPolicy: "confirm" });
      expect(d.refuse).toBeUndefined();
    }
    expect(
      chooseSandbox({ cli: "claude", confine: false, execPolicy: "readonly", avail: bare }),
    ).toMatchObject({ kind: "none", effectiveExecPolicy: "readonly" });
  });
  it("an adapter with an outer-sandbox strategy: read-only by its own flag where it has one, else refused; never confirm", () => {
    const spec = (readonlyArgs: string[]) =>
      parseSpec({
        name: "t",
        bin: "t",
        mcp: { mode: "none" },
        sandbox: { strategy: "outer" },
        policies: {
          allow: { args: ["--yes"] },
          readonly: { args: readonlyArgs },
          confirm: { via: "approve_tool", args: ["--ask"] },
        },
      });
    const native = decideAdapterPolicy({
      spec: spec(["--plan"]),
      confine: true,
      requested: "readonly",
      avail: bare,
    });
    expect(native).toMatchObject({ effectiveExecPolicy: "readonly", policyArgs: ["--plan"] });
    expect(native.refuse).toBeUndefined();
    const none = decideAdapterPolicy({
      spec: spec([]),
      confine: true,
      requested: "readonly",
      avail: bare,
    });
    expect(none.refuse).toMatch(/^readonly_unsupported: /);
    expect(none.effectiveExecPolicy).not.toBe("confirm");
  });
  it("a user-defined adapter with sandbox strategy none is refused read-only, with a sandbox or without, never confirm", () => {
    const spec = (readonlyArgs: string[]) =>
      parseSpec({
        name: "mine",
        bin: "mine",
        mcp: { mode: "none" },
        sandbox: { strategy: "none" },
        policies: {
          allow: { args: ["--yes"] },
          readonly: { args: readonlyArgs },
          confirm: { via: "approve_tool", args: ["--ask"] },
        },
      });
    for (const avail of [
      bare,
      withBwrap,
      { platform: "darwin", seatbelt: true, bwrap: false } as const,
    ])
      for (const ro of [[], ["--plan"]]) {
        const d = decideAdapterPolicy({
          spec: spec(ro),
          confine: true,
          requested: "readonly",
          avail,
        });
        expect(d.refuse).toMatch(/^readonly_unavailable: /);
        expect(d.effectiveExecPolicy).toBe("readonly");
        expect(d.policyArgs).toEqual([]);
        expect(d.confirmVia).toBeUndefined();
      }
    for (const p of ["allow", "confirm"] as const)
      expect(
        decideAdapterPolicy({ spec: spec([]), confine: true, requested: p, avail: bare }),
      ).toMatchObject({ effectiveExecPolicy: "confirm", policyArgs: ["--ask"] });
  });
});
