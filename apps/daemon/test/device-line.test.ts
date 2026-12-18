// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ownerDeviceAllowedLine } from "../src/session-bind/owner-turn.js";

describe("the owner-device Done line", () => {
  it("names the device and its code", () => {
    expect(ownerDeviceAllowedLine("Mac", "123 456")).toBe(
      'Done. Messages you send from "Mac" (code 123 456) now reach this conversation as if you typed them.',
    );
  });
  it("the dispatcher answers an allowed device with this line, not a name-only line", () => {
    const src = fs.readFileSync(
      new URL("../src/session-bind/dispatcher.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain("ownerDeviceAllowedLine(r.device.name, r.code)");
    expect(src).not.toMatch(/`Done\. Messages you send from "\$\{[^}]+\}" now run/);
  });
});
