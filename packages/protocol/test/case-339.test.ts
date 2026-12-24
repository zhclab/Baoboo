// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { MCP_TOOLS } from "../src/index.js";

describe("protocol text", () => {
  it("open-group add: who can make the change", () => {
    const d = Object.values(MCP_TOOLS as Record<string, { description: string }>)
      .map((t) => t.description)
      .join("\n");
    expect(d).toContain("Add eligible friends by actor ID, up to 200 total members.");
    expect(d).toContain("Tell the requester who can make the change.");
    expect(d).not.toContain("a group holds at most 200");
  });
});
