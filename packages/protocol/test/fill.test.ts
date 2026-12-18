// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { fill, noteLine } from "../src/ask/status.js";
import { fillTemplate } from "../src/index.js";

const ODD = [
  "{owner}",
  "{name}",
  "{ai}",
  "{time}",
  "{to_owner}",
  "$&",
  "$1",
  "$$",
  "$`",
  "$'",
  "{",
];

describe("filling a sentence", () => {
  it("each value is put in as it is, whatever it holds", () => {
    for (const odd of ODD) {
      expect(
        fill("{ai} of {owner}: {name}, {time}", { ai: odd, owner: "O", name: "N", time: "T" }),
      ).toBe(`${odd} of O: N, T`);
      expect(fill("{ai} of {owner}: {name}", { ai: "A", owner: odd, name: odd })).toBe(
        `A of ${odd}: ${odd}`,
      );
      expect(fillTemplate("{a}, {b}, {a}", { a: odd, b: "B" })).toBe(`${odd}, B, ${odd}`);
    }
  });

  it("a missing name or time is empty; a word with no value stays as written", () => {
    expect(fill("{name}{time}.", { ai: "A", owner: "O" })).toBe(".");
    expect(fillTemplate("{a} {constructor} {toString}", { a: "x" })).toBe(
      "x {constructor} {toString}",
    );
  });

  it("a line of the owner's list names the person as they are called", () => {
    const line = noteLine(
      {
        id: "n",
        rule: "M4",
        subject: { id: "s", name: "{owner}" },
        owner_action: "invite_back",
        created_at: "2026-11-30T10:00:00.000Z",
      },
      { ai: "{name}", owner: "Olga" },
    );
    expect(line.text).toBe(
      "{owner} was a friend of {name} but not of you, so the update ended that.",
    );
  });
});
