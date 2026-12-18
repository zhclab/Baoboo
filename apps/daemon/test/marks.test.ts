// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import * as P from "@baoboo/protocol";
import { MASK, MASKED_ANSWER, MASKED_LINE, maskSecrets } from "../src/tasks/secret-mask.js";
import { scanSecrets } from "../src/session-bind/secrets.js";

describe("one set of masking marks", () => {
  it("the daemon's marks are the protocol's", () => {
    expect(MASK).toBe(P.MASK);
    expect(MASKED_LINE).toBe(P.MASKED_LINE);
    expect(MASKED_ANSWER).toBe(P.MASKED_ANSWER);
  });
  it("a masked text carries a mark the reader's app recognises, and the mark never scans as a secret", () => {
    const m = maskSecrets("use password=hunter2-Zq9!x7 to sign in");
    expect(m.count).toBeGreaterThan(0);
    expect(P.hasMaskedMark(m.text)).toBe(true);
    expect(scanSecrets(m.text).hit).toBe(false);
  });
});
