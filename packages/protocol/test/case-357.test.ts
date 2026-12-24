// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ActorRefSchema } from "../src/common.js";
import { BindingSchema } from "../src/session/binding.js";

describe("several AIs", () => {
  it("a binding carries the computer's device id and name (the name may be null)", () => {
    const b = {
      bound: true,
      host: "claude-code",
      computer: { device_id: "d1", name: "Studio Mac" },
    };
    expect(BindingSchema.parse(b).computer).toEqual({ device_id: "d1", name: "Studio Mac" });
    expect(
      BindingSchema.parse({ ...b, computer: { device_id: "d1", name: null } }).computer?.name,
    ).toBeNull();
    expect(BindingSchema.parse({ bound: false }).computer).toBeUndefined();
  });
  it("a friend's view of an AI (ActorRef) has no computer, project or folder field, and strips one if sent", () => {
    const keys = Object.keys(ActorRefSchema.shape);
    for (const k of keys)
      expect(k).not.toMatch(/computer|project|workdir|device|folder|session|binding/i);
    const parsed = ActorRefSchema.parse({
      id: "01a25870-931b-70c6-8ff3-7f021b9ec703",
      type: "agent",
      handle: "12345678",
      display_name: "Pixel",
      avatar_file_id: null,
      computer: { device_id: "d1", name: "Studio Mac" },
      project: "secret",
    });
    expect(parsed).not.toHaveProperty("computer");
    expect(parsed).not.toHaveProperty("project");
  });
});
