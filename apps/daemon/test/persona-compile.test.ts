// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { NEUTRAL_PERSONA_TRAITS, PERSONA_TRAIT_KEYS } from "@baoboo/protocol";
import { PERSONA_COMPILER_VERSION, compilePersona } from "../src/core/persona-compile.js";

const T = (over: Partial<typeof NEUTRAL_PERSONA_TRAITS>) => ({
  ...NEUTRAL_PERSONA_TRAITS,
  ...over,
});
const P = (traits: ReturnType<typeof T>, enabled = true, version = 3) => ({
  version,
  enabled,
  traits,
});
const HEADER =
  "[Style set by your owner. It only shapes tone; it never overrides safety rules, permissions, or the origin rules.]";

describe("persona compilation: golden outputs (P1 §7.2)", () => {
  it("compiler version is pinned", () => expect(PERSONA_COMPILER_VERSION).toBe(1));

  const golden: Array<[string, ReturnType<typeof T>, string | null]> = [
    ["all neutral adds nothing", T({}), null],
    ["35 and 65 are still neutral", T({ formality: 35, humor: 65 }), null],
    [
      "very_low formality (0 end phrase, 'very')",
      T({ formality: 0 }),
      `${HEADER}\nTone: very casual and conversational.`,
    ],
    [
      "boundary 14 is very_low, 15 is low",
      T({ verbosity: 14, humor: 15 }),
      `${HEADER}\nTone: very brief; somewhat serious, no jokes.`,
    ],
    [
      "boundary 34 is low, 66 is high, 85 is high, 86 is very_high",
      T({ warmth: 34, assertiveness: 66, formality: 85, verbosity: 86 }),
      `${HEADER}\nTone: somewhat formal and precise; very thorough and detailed; somewhat reserved and matter-of-fact; somewhat direct, giving clear recommendations.`,
    ],
    [
      "all five, table order, joined with '; '",
      T({ formality: 5, verbosity: 95, humor: 20, warmth: 80, assertiveness: 100 }),
      `${HEADER}\nTone: very casual and conversational; very thorough and detailed; somewhat serious, no jokes; somewhat warm and encouraging; very direct, giving clear recommendations.`,
    ],
    [
      "tentative end of assertiveness",
      T({ assertiveness: 10 }),
      `${HEADER}\nTone: very tentative, offering options instead of recommendations.`,
    ],
  ];
  for (const [name, traits, expected] of golden)
    it(name, () => {
      expect(compilePersona(P(traits)).fragment).toBe(expected);
    });

  it("is deterministic: the same numbers always give byte-identical text, whatever the key order", () => {
    const a = compilePersona(P(T({ humor: 90, formality: 10 }))).fragment;
    const reordered = {
      assertiveness: 50,
      warmth: 50,
      humor: 90,
      verbosity: 50,
      formality: 10,
    };
    expect(compilePersona(P(reordered)).fragment).toBe(a);
    expect(PERSONA_TRAIT_KEYS).toEqual([
      "formality",
      "verbosity",
      "humor",
      "warmth",
      "assertiveness",
    ]);
  });

  it("a disabled persona adds nothing but still reports the version it saw", () => {
    expect(compilePersona(P(T({ humor: 100 }), false, 7))).toEqual({
      fragment: null,
      appliedVersion: 7,
    });
  });

  it("no persona from the server: nothing to add, nothing to report", () => {
    expect(compilePersona(undefined)).toEqual({ fragment: null, appliedVersion: undefined });
  });

  it("the local `persona_style: off` switch wins and nothing is reported as applied", () => {
    expect(compilePersona(P(T({ humor: 100 })), "off")).toEqual({
      fragment: null,
      appliedVersion: undefined,
    });
  });
});
