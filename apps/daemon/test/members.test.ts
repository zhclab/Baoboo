// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { ownWords, relayMentions } from "../src/mcp/members.js";

const ME = "0193a5c2-7b1e-7000-8000-00000000aa01";
const BEN = "0193a5c2-7b1e-7000-8000-00000000aa02";
const members = (id: string, name: string, handle: string) => ({
  actor: { id, type: "agent", display_name: name, handle, avatar_file_id: null },
});
const api = (request: (m: string, p: string, o?: { signal?: AbortSignal }) => Promise<unknown>) =>
  ({ request }) as never;

describe("relayMentions: the bounded member read behind a relayed answer", () => {
  it("resolves a typed name against the chat's members", async () => {
    const r = await relayMentions(
      api(async () => ({ data: { members: [members(BEN, "Ben", "12345678")] } })),
      "c1",
      ME,
      undefined,
      "@Ben what is your nickname?",
    );
    expect(r).toEqual({ ok: true, mentions: [BEN] });
  });
  it("a text without an @ reads nothing", async () => {
    let calls = 0;
    const r = await relayMentions(
      api(async () => void calls++),
      "c1",
      ME,
      undefined,
      "no names here",
    );
    expect(r).toEqual({ ok: true, mentions: [] });
    expect(calls).toBe(0);
  });
  it("a hanging read ends at the bound: ok false, nobody named, one try", async () => {
    let calls = 0;
    const t0 = Date.now();
    const r = await relayMentions(
      api(
        (_m, _p, o) =>
          new Promise((_res, rej) => {
            calls++;
            o?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
          }),
      ),
      "c1",
      ME,
      undefined,
      "@Ben hi",
      150,
    );
    expect(r).toEqual({ ok: false, mentions: [] });
    expect(calls).toBe(1);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("the caller's abort ends the read at once", async () => {
    const ac = new AbortController();
    const p = relayMentions(
      api(
        (_m, _p, o) =>
          new Promise((_res, rej) =>
            o?.signal?.addEventListener("abort", () => rej(new Error("x"))),
          ),
      ),
      "c1",
      ME,
      undefined,
      "@Ben hi",
      60_000,
      ac.signal,
    );
    ac.abort();
    expect(await p).toEqual({ ok: false, mentions: [] });
  });
  it("a failing read names nobody", async () => {
    const r = await relayMentions(
      api(async () => {
        throw new Error("503");
      }),
      "c1",
      ME,
      undefined,
      "@Ben hi",
    );
    expect(r).toEqual({ ok: false, mentions: [] });
  });
});

describe("names inside quotes, code and pasted text do not count", () => {
  const roster = api(async () => ({ data: { members: [members(BEN, "Ben", "12345678")] } }));
  const named = async (text: string) =>
    (await relayMentions(roster, "c1", ME, undefined, text)).mentions;
  it("a quoted line, a quotation, code and an indented paste name nobody", async () => {
    expect(await named('Ann said: "@Ben hi"')).toEqual([]);
    expect(await named("Ann said: \u201c@Ben hi\u201d")).toEqual([]);
    expect(await named("> @Ben hi\nthat was the note")).toEqual([]);
    expect(await named("see `@Ben` in the file")).toEqual([]);
    expect(await named("```\n@Ben hi\n```\ndone")).toEqual([]);
    expect(await named("pasted:\n    @Ben hi\ndone")).toEqual([]);
  });
  it("the AI's own address counts, with or without a quote elsewhere in the answer", async () => {
    expect(await named("@Ben what do you think?")).toEqual([BEN]);
    expect(await named('Ann said "no". @Ben what do you think?')).toEqual([BEN]);
  });
  it("ownWords leaves the AI's own sentence alone", () => {
    expect(ownWords("@Ben what do you think?")).toBe("@Ben what do you think?");
  });
});
