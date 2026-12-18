// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askKey } from "../src/core/ask.js";
import {
  pairAnswerIsYes,
  pairOwnerQuestion,
  terminalPairConfirm,
} from "../src/commands/pair-confirm.js";

function fakeTty(): PassThrough & {
  isTTY: boolean;
  isRaw: boolean;
  setRawMode: (b: boolean) => unknown;
} {
  const s = new PassThrough() as PassThrough & {
    isTTY: boolean;
    isRaw: boolean;
    setRawMode: (b: boolean) => unknown;
  };
  s.isTTY = true;
  s.isRaw = false;
  s.setRawMode = (b: boolean) => {
    s.isRaw = b;
    return s;
  };
  return s;
}

const answer = async (key: string): Promise<{ a: string; shown: string; rawAfter: boolean }> => {
  const input = fakeTty();
  const output = new PassThrough();
  let shown = "";
  output.on("data", (d) => (shown += String(d)));
  const p = askKey(pairOwnerQuestion({ display_name: "Alex Chen", handle: "48271160" }, "darwin"), {
    input,
    output,
    settleMs: 10,
  });
  expect(input.isRaw).toBe(true);
  await new Promise((r) => setTimeout(r, 40));
  await new Promise((r) => setImmediate(r));
  input.write(key);
  const a = await p;
  return { a, shown, rawAfter: input.isRaw };
};

describe("the pairing question defaults to no and takes one key", () => {
  it("shows the warning with the Baoboo ID above the [y/N] question", async () => {
    const { shown } = await answer("n");
    expect(shown).toContain(
      "Only say yes if 4827 1160 matches the Baoboo ID on your Me tab. If someone sent you this, say no.\n",
    );
    expect(shown).toContain(
      'Connect this Mac to "\u2068Alex Chen\u2069" (Baoboo ID 4827 1160)? [y/N] ',
    );
  });

  it.each([
    ["\r", false],
    ["\n", false],
    ["\u0003", false],
    ["\u0004", false],
    ["\u001b", false],
    [" ", false],
    ["n", false],
    ["y", true],
    ["Y", true],
  ])("key %j -> yes is %s, and the terminal is left as it was", async (key, yes) => {
    const { a, rawAfter } = await answer(key);
    expect(pairAnswerIsYes(a)).toBe(yes);
    expect(rawAfter).toBe(false);
  });

  it.each([["yes\n"], ["y\r"], ["yy"], ["y\n"], ["\u001b[A"], ["Y\r\n"]])(
    "a chunk of more than one key %j is no",
    async (chunk) => {
      const { a, shown, rawAfter } = await answer(chunk);
      expect(a).toBe("");
      expect(pairAnswerIsYes(a)).toBe(false);
      expect(shown.endsWith("[y/N] \n")).toBe(true);
      expect(rawAfter).toBe(false);
    },
  );

  it("a closed input is no", async () => {
    const input = fakeTty();
    const p = askKey("? ", { input, output: new PassThrough() });
    input.end();
    expect(pairAnswerIsYes(await p)).toBe(false);
  });

  it("the terminal confirm says no on Return", async () => {
    const c = terminalPairConfirm({}, { isTty: true, officialOnly: true, ask: async () => "" });
    expect(await c!({ display_name: "Alex Chen", handle: "48271160" })).toBe(false);
  });
});
