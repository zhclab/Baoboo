// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { maskOutgoing } from "../src/api/outgoing.js";
import { maskPath } from "../src/mcp/permissions.js";
import { MASK } from "@baoboo/protocol";

const card = (cwd: string) =>
  maskOutgoing("POST", "/v1/permissions", {
    v: 1,
    tool_name: "Bash",
    description: "Bash: ls",
    input_preview: '{"command":"ls"}',
    reason: "confirm",
    cwd,
  }) as { cwd: string };

describe("the folder on an owner card leaves as the card built it", () => {
  it("a macOS temporary folder (the heuristic's false key) is shown whole", () => {
    const tmp =
      "/private/var/folders/sv/jjfxwj0j6d1cxl22n8vx3f380000gp/T/baoboo-adp-cdw9fa/Workspaces/58527044/0193a5c2-7b1e-7000-8000-0000000c0001";
    expect(maskPath(tmp)).toBe(tmp);
    expect(card(tmp).cwd).toBe(tmp);
  });

  it("an ordinary workspace folder is shown whole", () => {
    const ws = "/Users/owner/Baoboo/Workspaces/58527044/0193a5c2-7b1e-7000-8000-0000000c0001";
    expect(card(ws).cwd).toBe(ws);
  });

  it("a folder whose name is a token (a strong rule) is still hidden, as askOwner hid it", () => {
    const withToken = "/Users/owner/ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8" + "/work";
    const sent = card(withToken).cwd;
    expect(sent).toContain(MASK);
    expect(sent).not.toContain("ghp_a1B2");
    expect(card(maskPath(withToken)).cwd).toBe(maskPath(withToken));
  });
});
