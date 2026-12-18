// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { maskChatText, maskOutgoing } from "../src/api/outgoing.js";
import { maskSecrets } from "../src/tasks/secret-mask.js";

const FACTS = ["FACT-KESTREL-41", "FACT-PLOVER-77", "FACT-HERON-55"];
const answer = (fact: string) => `From the session: the codename is ${fact} (Q-12345) [call 1]`;

describe("the planted fact's answer is not a secret", () => {
  it.each(FACTS)("%s passes every mask layer unchanged", (fact) => {
    const text = answer(fact);
    expect(maskSecrets(text).text).toBe(text);
    expect(maskChatText(text).text).toBe(text);
    const body = maskOutgoing("POST", "/v1/conversations/c1/messages", { v: 1, content: text }) as {
      content: string;
    };
    expect(body.content).toBe(text);
  });

  it("a real key in the same sentence is still hidden (the layers above are not off)", () => {
    const text = `From the session: the codename is FACT-KESTREL-41, key sk-ant-api03-${"A".repeat(90)}`;
    expect(maskChatText(text).text).toContain("[hidden");
    expect(maskChatText(text).text).toContain("FACT-KESTREL-41");
  });
});
