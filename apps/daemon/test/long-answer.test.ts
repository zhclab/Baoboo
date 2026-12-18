// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { LIMITS } from "@baoboo/protocol";
import { SHORTENED_NOTE, fitAnswer, fitText, openFenceAt } from "../src/api/outgoing.js";
import { askAnswerContent } from "../src/tasks/engine.js";

describe("long answers", () => {
  it("an answer that fits is sent as it is", () => {
    expect(fitAnswer("short", 100)).toBe("short");
  });
  it("keeps a long word that ends in punctuation at the cut without searching every suffix", () => {
    const prefix = "x".repeat(65_535) + "!";
    const started = performance.now();
    expect(fitText(prefix + "rest", prefix.length)).toBe(prefix);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
  it("one past the limit is cut within it and ends saying it was shortened", () => {
    const max = LIMITS.content_max_codepoints;
    const out = fitAnswer("word ".repeat(max), max);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(out.endsWith(SHORTENED_NOTE)).toBe(true);
  });
  it("a cut inside a code block closes it before the note", () => {
    const out = fitAnswer(`intro\n\`\`\`python\n${"x = 1\n".repeat(200)}`, 300);
    expect(out.length).toBeLessThanOrEqual(300);
    expect(out.endsWith(`\n\`\`\`${SHORTENED_NOTE}`)).toBe(true);
    expect(openFenceAt(out.slice(0, -SHORTENED_NOTE.length))).toBeUndefined();
  });
  it("a four-backtick block with an inner bash fence closes with four; ~~~ closes with ~~~", () => {
    const four = fitAnswer(`\`\`\`\`md\n\`\`\`bash\n${"echo a\n".repeat(100)}`, 250);
    expect(four.endsWith(`\n\`\`\`\`${SHORTENED_NOTE}`)).toBe(true);
    const tilde = fitAnswer(`~~~\n${"y\n".repeat(200)}`, 250);
    expect(tilde.endsWith(`\n~~~${SHORTENED_NOTE}`)).toBe(true);
  });
  it(") a cut after a closed block adds no fence; the length never passes max", () => {
    const src = `\`\`\`\ncode\n\`\`\`\n${"word ".repeat(200)}`;
    const out = fitAnswer(src, 200);
    expect(out.endsWith(SHORTENED_NOTE)).toBe(true);
    expect(out.slice(0, -SHORTENED_NOTE.length)).not.toMatch(/\n```$/);
    for (let max = 90; max < 140; max++) {
      const o = fitAnswer(`a\n\`\`\`js\n${"z\n".repeat(200)}`, max);
      expect(o.length).toBeLessThanOrEqual(max);
    }
  });
  it("a closer indented four spaces does not close the block", () => {
    expect(openFenceAt("```\ncode\n    ```\nmore")).toBe("```");
    expect(openFenceAt("```\ncode\n   ```\nmore")).toBeUndefined();
  });
  it("an Ask answer past the limit says so too (masked or not)", () => {
    const max = LIMITS.content_max_codepoints;
    const out = askAnswerContent({ text: "a ".repeat(max), count: 0 } as never);
    expect(out.length).toBeLessThanOrEqual(max);
    expect(out.endsWith(SHORTENED_NOTE)).toBe(true);
  });
});

describe("the Ask reply tool and a long answer", () => {
  it("names the limit, and a too-long answer is refused with what to do next (nothing posted)", async () => {
    const { TaskReplyHost, REPLY_MAX_CHARS } = await import("../src/tasks/reply-mcp.js");
    const host = new TaskReplyHost();
    await host.start();
    const posted: string[] = [];
    const { token } = host.register({
      post: async (t: string) => (posted.push(t), { ok: true, messageId: null }),
    } as never);
    const rpc = async (method: string, params: unknown) => {
      const r = await fetch(host.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return (await r.json()) as { result: Record<string, unknown> };
    };
    try {
      const list = await rpc("tools/list", {});
      expect(JSON.stringify(list.result)).toContain(`at most ${REPLY_MAX_CHARS} UTF-16 code units`);
      const r = await rpc("tools/call", {
        name: "reply",
        arguments: { text: "x".repeat(REPLY_MAX_CHARS + 1) },
      });
      expect(r.result.isError).toBe(true);
      expect(JSON.stringify(r.result)).toMatch(/Shorten it .* call reply with the whole answer/);
      expect(posted).toEqual([]);
      const ok = await rpc("tools/call", {
        name: "reply",
        arguments: { text: "y".repeat(20_000) },
      });
      expect(ok.result.isError).not.toBe(true);
      expect(posted[0]).toHaveLength(20_000);
    } finally {
      await host.stop();
    }
  });
  it("both answer caps are 30,000 and fit inside what the server takes", async () => {
    const { REPLY_MAX_CHARS } = await import("../src/tasks/reply-mcp.js");
    const { CODEX_ANSWER_MAX } = await import("../src/session-bind/codex-codrive.js");
    expect(REPLY_MAX_CHARS).toBe(30_000);
    expect(CODEX_ANSWER_MAX).toBe(30_000);
    expect(REPLY_MAX_CHARS).toBeLessThan(LIMITS.content_max_codepoints);
  });
});

describe("the shortened note gives the way on", () => {
  it("says how to get the rest, and no sentence is over 120 characters", () => {
    expect(SHORTENED_NOTE).toContain("continue from where you stopped");
    for (const s of SHORTENED_NOTE.split(/(?<=\.)\s+/)) expect(s.length).toBeLessThanOrEqual(120);
  });
  it("the cut answer with the note never exceeds the limit, also with a surrogate pair or a fence at the cut", () => {
    const max = LIMITS.content_max_codepoints;
    for (const unit of ["😀", "word ", "a"]) {
      const out = fitAnswer(unit.repeat(max + 10), max);
      expect(out.length).toBeLessThanOrEqual(max);
      expect(out.endsWith(SHORTENED_NOTE)).toBe(true);
    }
    const fenced = fitAnswer(`\`\`\`ts\n${"let x = 1;\n".repeat(max)}`, max);
    expect(fenced.length).toBeLessThanOrEqual(max);
    expect(fenced.endsWith(`\n\`\`\`${SHORTENED_NOTE}`)).toBe(true);
  });
});
