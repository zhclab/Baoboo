// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { MCP_SERVER_NAME } from "../src/mcp/server.js";

describe("daemon", () => {
  it("registers its MCP server under the protocol name", () => {
    expect(MCP_SERVER_NAME).toBe("baoboo");
  });
});
