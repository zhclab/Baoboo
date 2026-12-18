// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { maskOutgoing } from "../src/api/outgoing.js";

const FAKE_TOKEN = ["sk", "live", "9f8e7d6c5b4a3f2e1d0c9b8a"].join("-");
const MAC_TMP = "/private/var/folders/l9/t3lchqy92sx_y0jwfttj2fgw0000gn/T/permmode-abc123";
const body = (extra: Record<string, unknown>) => ({
  v: 1,
  wake_id: "w",
  conversation_id: "c",
  tool_name: "Bash",
  description: "Run a command",
  input_preview: "ls",
  reason: "ask",
  ...extra,
});

describe("the card's working folder is never hidden as a secret", () => {
  it("a macOS temp folder in cwd leaves whole", () => {
    const out = maskOutgoing("POST", "/v1/permissions", body({ cwd: MAC_TMP })) as { cwd: string };
    expect(out.cwd).toBe(MAC_TMP);
  });
  it("other text on the same card keeps the check", () => {
    const out = maskOutgoing(
      "POST",
      "/v1/permissions",
      body({
        cwd: MAC_TMP,
        input_preview: `curl -H 'Authorization: Bearer ${FAKE_TOKEN}'`,
      }),
    ) as { input_preview: string; cwd: string };
    expect(out.input_preview).not.toContain(FAKE_TOKEN);
    expect(out.cwd).toBe(MAC_TMP);
  });
});
