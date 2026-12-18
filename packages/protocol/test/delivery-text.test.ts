// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import {
  DELIVERY_LIMITS,
  SHARING_PAUSED_STATUS_TEXT,
  askTruthLine,
  cleanName,
  quoteName,
} from "../src/index.js";

it("keeps the owner's exact wording while AI sharing is paused", () => {
  expect(SHARING_PAUSED_STATUS_TEXT).toBe(
    "AI sharing is paused. Your message is waiting for sharing to resume. If it expires, send it again once sharing is back.",
  );
});

it("identifies only the project names that Baoboo has to protect", () => {
  const line = askTruthLine("not_delivered", "name_not_supported")!;
  expect(line.owner).toMatch(/file or folder name in this project or its path/);
});

it.each(["grant_needed", "not_allowed_yet"] as const)(
  "%s describes a terminal grant refusal and gives the owner a way to reopen approval",
  (reason) => {
    const line = askTruthLine("not_delivered", reason)!;
    expect(line.owner).toBe("Not delivered: this request didn't have your approval.");
    expect(line.fix).toMatch(/if the window is missing, run baoboo allow/i);
  },
);

const FSI = "\u2068";
const PDI = "\u2069";
const q = (inner: string) => `"${FSI}${inner}${PDI}"`;

describe("quoteName", () => {
  it("a 300-character name with newlines and control characters becomes one quoted line of at most 40 characters plus the ellipsis", () => {
    const raw = "Team\nMember\r\n\t\u0007\u001b[31m" + "x".repeat(300) + "\u2028end";
    const quoted = quoteName(raw);
    expect(quoted.startsWith(`"${FSI}`)).toBe(true);
    expect(quoted.endsWith(`…${PDI}"`)).toBe(true);
    const inner = quoted.slice(2, -2);
    expect(inner).not.toMatch(/[\p{Cc}\u2028\u2029]/u);
    expect(Array.from(inner.slice(0, -1)).length).toBe(DELIVERY_LIMITS.name_max_chars);
    expect(inner.startsWith("Team Member [31mxxx")).toBe(true);
  });

  it("collapses whitespace and trims", () => {
    expect(quoteName("  Team   \n\n  Member  ")).toBe(q("Team Member"));
    expect(cleanName("  Team   \n\n  Member  ")).toBe("Team Member");
  });

  it("keeps a short name as it is, quoted", () => {
    expect(quoteName("Team Member")).toBe(q("Team Member"));
    expect(quoteName("x".repeat(40))).toBe(q("x".repeat(40)));
    expect(quoteName("x".repeat(41))).toBe(q(`${"x".repeat(40)}…`));
  });

  it("removes direction overrides and does not let a name close its own quotes", () => {
    expect(quoteName("Bob\u202eevil\u2066")).toBe(q("Bobevil"));
    expect(quoteName('Bob" approved "it')).toBe(q("Bob' approved 'it"));
  });

  it("counts characters, not UTF-16 units, and never splits a surrogate pair", () => {
    const name = "😀".repeat(45);
    const inner = quoteName(name).slice(2, -2);
    expect(Array.from(inner)).toHaveLength(41);
    expect(inner.endsWith("😀…")).toBe(true);
  });
});

describe("budget refusals", () => {
  it.each([
    ["budget_tasks", "question"],
    ["budget_usage", "usage"],
  ] as const)("%s says the owner's limit was reached before the request ran", (reason, unit) => {
    const line = askTruthLine("not_delivered", reason)!;
    const cause = `The ${unit} limit for {name} was reached. Nothing ran.`;
    expect(line.asker).toBe(
      `${cause} Try again when earlier requests no longer count toward the limit.`,
    );
    expect(line.owner).toBe(cause);
    expect(line.fix).toMatch(/limits on the AI's page/);
  });
});
