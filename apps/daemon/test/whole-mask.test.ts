// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const stub = vi.hoisted(() => ({ on: false }));
vi.mock("../src/session-bind/secrets.js", async (orig) => {
  const real = await orig<typeof import("../src/session-bind/secrets.js")>();
  return {
    ...real,
    scanSecrets: (t: string) =>
      stub.on && t.includes("SECRET-ACROSS\nLINES")
        ? { hit: true, kinds: ["heuristic_secret"] }
        : real.scanSecrets(t),
    secretSpans: (t: string, ...rest: unknown[]) =>
      stub.on && t.includes("SECRET-ACROSS\nLINES")
        ? []
        : (real.secretSpans as (...a: unknown[]) => unknown)(t, ...rest),
  };
});

const { maskSecrets, MASKED_ANSWER, MASKED_WHOLE, MASK, MASKED_LINE } =
  await import("../src/tasks/secret-mask.js");
const { outgoingReply, REPLY_MASKED_NOTE } = await import("../src/mcp/handlers.js");
const { maskOutgoing } = await import("../src/api/outgoing.js");
const { askAnswerContent } = await import("../src/tasks/engine.js");
const { scanSecrets } = await import("../src/session-bind/secrets.js");

const TEXT = "first part SECRET-ACROSS\nLINES second part";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "src");

describe("a text hidden whole says the owner was told only where the owner is told", () => {
  it("the whole-text sentence claims no notice, and the scanner reads none of the marks as a secret", () => {
    expect(MASKED_WHOLE).not.toMatch(/told|owner/i);
    for (const m of [MASK, MASKED_LINE, MASKED_WHOLE, MASKED_ANSWER]) {
      expect(scanSecrets(m).hit, m).toBe(false);
      expect(scanSecrets(m.replace(/[\s;.,:]/g, "")).hit, m).toBe(false);
    }
  });

  it("a proof: an AI's own message (MCP send) hidden whole never tells the friend the owner was told", () => {
    stub.on = true;
    try {
      expect(maskSecrets(TEXT).whole).toBe(true);
      const notes: string[] = [];
      const out = outgoingReply(TEXT, false, notes);
      expect(out).toBe(MASKED_WHOLE);
      expect(out).not.toMatch(/told/);
      expect(notes).toEqual([REPLY_MASKED_NOTE]);
    } finally {
      stub.on = false;
    }
  });

  it("the same for every other text that leaves the computer: a chat body, a status line", () => {
    stub.on = true;
    try {
      const chat = maskOutgoing(
        "POST",
        "/v1/conversations/0193a5c2-7b1e-7000-8000-0000000c0001/messages",
        {
          v: 1,
          type: "text",
          content: TEXT,
        },
      ) as { content: string };
      expect(chat.content).toBe(MASKED_WHOLE);
      expect(
        JSON.stringify(maskOutgoing("POST", "/v1/not-declared", { status: TEXT })),
      ).not.toMatch(/told/);
    } finally {
      stub.on = false;
    }
  });

  it("the Ask answer, whose path adds the owner's notice, keeps the sentence that says so", () => {
    stub.on = true;
    try {
      const m = maskSecrets(TEXT, MASKED_ANSWER);
      expect(m.whole).toBe(true);
      expect(askAnswerContent(m)).toBe(MASKED_ANSWER);
    } finally {
      stub.on = false;
    }
  });

  it("class sweep: the owner-told sentence is used only by the Ask path that adds the owner's notice", () => {
    const users: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts") && /\bMASKED_ANSWER\b/.test(fs.readFileSync(p, "utf8")))
          users.push(path.relative(SRC, p));
      }
    };
    walk(SRC);
    expect(users.sort()).toEqual(["tasks/engine.ts", "tasks/secret-mask.ts"]);
    const engine = fs.readFileSync(path.join(SRC, "tasks", "engine.ts"), "utf8");
    const at = engine.indexOf("maskSecrets(text, MASKED_ANSWER)");
    expect(at).toBeGreaterThan(0);
    expect(engine.slice(at, at + 600)).toMatch(
      /if \(m\.count > 0\)[\s\S]*addHeld[\s\S]*maskedNotice\(m/,
    );
  });
});
