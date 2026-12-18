// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { assertPathAllowed } from "../src/mcp/files.js";

describe("a folder the AI may not open", () => {
  it("says whose step it is, with no setting name", () => {
    let message = "";
    try {
      assertPathAllowed("/definitely/not/allowed/here", ["/tmp/some-root-scratch"]);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^That folder isn't one this AI may open: /);
    expect(message).toMatch(/Its owner can add the folder in the AI's settings\.$/);
    expect(message).not.toMatch(/file_roots|path_not_allowed/);
  });
});
