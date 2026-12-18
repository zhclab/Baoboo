// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { expect, it } from "vitest";
import { rustCodeOnly } from "./rust-code-only.js";

const src = [
  'fn a() { call("resume"); }',
  "#[cfg(test)]",
  "mod t1 {",
  '    fn x() { assert!(!"resume".is_empty()); }',
  "}",
  'fn later() { call("resume"); }',
  "#[cfg(test)]",
  "mod t2 {",
  '    fn y() { let _ = "resume"; }',
  "}",
  "",
].join("\n");

it("keeps production code after a test module and drops every test module", () => {
  const code = rustCodeOnly(src);
  expect([...code.matchAll(/"resume"/g)].length).toBe(2);
  expect(code).toContain("fn later()");
  expect(code).not.toContain("mod t1");
  expect(code).not.toContain("mod t2");
});

it("the old cut at the first #[cfg(test)] would have missed the second literal", () => {
  expect([...(src.split("#[cfg(test)]")[0] ?? "").matchAll(/"resume"/g)].length).toBe(1);
});
