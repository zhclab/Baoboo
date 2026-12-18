// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nonEmpty } from "./every.js";
import * as content from "../src/session-bind/grants-content.js";

const swift = fs.readFileSync(
  path.join(import.meta.dirname, "..", "native", "approve-helper", "main.swift"),
  "utf8",
);

function swiftString(lit: string): string {
  return lit.replace(/\\(u\{([0-9a-fA-F]+)\}|.)/g, (_m, e: string, hex?: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : e === "n" ? "\n" : e === "t" ? "\t" : e,
  );
}
const STR = String.raw`"((?:[^"\\]|\\.)*)"`;

function swiftConstants(): Map<string, string | Record<string, string>> {
  const out = new Map<string, string | Record<string, string>>();
  for (const m of swift.matchAll(new RegExp(String.raw`^let ([A-Z][A-Z0-9_]*) = ${STR}\s*$`, "gm")))
    out.set(m[1]!, swiftString(m[2]!));
  for (const m of swift.matchAll(/^let ([A-Z][A-Z0-9_]*): \[BS: String\] = \[([\s\S]*?)\]\s*$/gm)) {
    const table: Record<string, string> = {};
    for (const p of m[2]!.matchAll(new RegExp(`${STR}\\s*:\\s*${STR}`, "g")))
      table[swiftString(p[1]!)] = swiftString(p[2]!);
    out.set(m[1]!, table);
  }
  return out;
}

describe("the approval window says what grants-content.ts says", () => {
  const consts = swiftConstants();
  const shared = [...consts.keys()].filter((k) => k in content);

  it("every label, note and hint both sides define is the same text", () => {
    for (const k of nonEmpty(shared, "labels both sides define"))
      expect(consts.get(k), k).toEqual((content as Record<string, unknown>)[k]);
  });

  it("the comparison covers the labels and the notes (it cannot pass by comparing nothing)", () => {
    for (const k of [
      "LEVEL_LABEL",
      "BUDGET_LABEL",
      "NOTE_ASK",
      "NOTE_ASK_CODEX",
      "NOTE_SANDBOX",
      "NOTE_CODRIVE",
      "HINT_MIXED",
    ])
      expect(shared, k).toContain(k);
    expect(consts.get("BUDGET_LABEL")).toEqual({
      light: "Low",
      standard: "Standard",
      heavy: "High",
    });
  });
});
