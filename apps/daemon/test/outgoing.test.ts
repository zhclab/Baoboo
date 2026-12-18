// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { NoticeScopeSchema } from "@baoboo/protocol";
import { maskOutgoing, maskOutgoingQuery } from "../src/api/outgoing.js";
import { newScopeToken } from "../src/mcp/scope.js";
import { maskSecrets } from "../src/tasks/secret-mask.js";

const MSG = "/v1/conversations/0193a5c2-7b1e-7000-8000-0000000c0001/messages";
const tokens = [
  ...Array.from({ length: 300 }, () => newScopeToken()),
  ...Array.from({ length: 300 }, () => crypto.randomBytes(32).toString("base64url")),
  ...Array.from({ length: 100 }, () => crypto.randomBytes(48).toString("base64url")),
];

describe("the notice scope token leaves as it is, in every field that carries it", () => {
  it("the stricter masker does hide such values in plain text (why the routes must name them)", () => {
    const hidden = tokens.filter((t) => maskSecrets(t).text !== t).length;
    expect(hidden).toBeGreaterThan(100);
    for (const t of tokens) expect(NoticeScopeSchema.safeParse(t).success).toBe(true);
  });

  it("a chat message's origin_scope", () => {
    for (const t of tokens) {
      const b = maskOutgoing("POST", MSG, {
        v: 1,
        type: "text",
        content: "hi",
        origin_scope: t,
      }) as {
        origin_scope: string;
      };
      expect(b.origin_scope).toBe(t);
    }
  });

  it("the notice acknowledgement's scope", () => {
    for (const t of tokens) {
      const b = maskOutgoing("POST", "/v1/delivery-notices/ack", {
        v: 1,
        scope: t,
        up_to: "0193a5c2-7b1e-7000-8000-0000000c0009",
      }) as { scope: string };
      expect(b.scope).toBe(t);
    }
  });

  it("the notice pull's scope (a query value)", () => {
    for (const t of tokens) {
      const q = maskOutgoingQuery({ scope: t, after: "0193a5c2" }, "GET", "/v1/delivery-notices");
      expect(q.scope).toBe(t);
    }
  });

  it("anything that is not a token of that shape, in the same fields, is masked as before", () => {
    const text = "the password is Summer2024!";
    expect(maskSecrets(text).text).not.toContain("Summer2024");
    const b = maskOutgoing("POST", MSG, { v: 1, content: "hi", origin_scope: text }) as Record<
      string,
      string
    >;
    expect(b.origin_scope).not.toContain("Summer2024");
    const a = maskOutgoing("POST", "/v1/delivery-notices/ack", { v: 1, scope: text }) as Record<
      string,
      string
    >;
    expect(a.scope).not.toContain("Summer2024");
    expect(maskOutgoingQuery({ scope: text }, "GET", "/v1/delivery-notices").scope).not.toContain(
      "Summer2024",
    );
    const tok = tokens.find((t) => maskSecrets(t).text !== t)!;
    const other = maskOutgoing("PUT", "/v1/presence", { v: 1, scope: tok }) as Record<
      string,
      string
    >;
    expect(other.scope).not.toBe(tok);
    expect(maskOutgoingQuery({ scope: tok }, "GET", "/v1/conversations").scope).not.toBe(tok);
    expect(maskOutgoingQuery({ scope: tok }).scope).not.toBe(tok);
  });
});
