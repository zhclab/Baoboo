// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { heldForVersion, PresenceEntrySchema, ReadinessSchema } from "../src/index.js";

const r = (headless: string) =>
  ReadinessSchema.parse({
    receivers: { live: 0, headless },
    program: "service",
    service_installed: true,
    version: "0.3.0",
  });

describe("heldForVersion", () => {
  it("only when every engine says the version is unchecked", () => {
    expect(heldForVersion([r("unchecked_version")])).toBe(true);
    expect(heldForVersion([r("unchecked_version"), r("missing")])).toBe(false);
    expect(heldForVersion([r("unchecked_version"), null])).toBe(false);
    expect(heldForVersion([])).toBe(false);
  });
});

describe("PresenceEntrySchema.held", () => {
  const base = {
    actor_id: "01920000-0000-7000-8000-000000000001",
    state: "offline",
    activity: "idle",
  };
  it("keeps the known value, drops an unknown one", () => {
    expect(PresenceEntrySchema.parse({ ...base, held: "unchecked_version" }).held).toBe(
      "unchecked_version",
    );
    expect(PresenceEntrySchema.parse({ ...base, held: "something_new" }).held).toBeUndefined();
  });
});
