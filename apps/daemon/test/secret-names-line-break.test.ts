// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { expect, it } from "vitest";
import * as rules from "../src/session-bind/secret-files.js";

it("every exported secret-path expression matches a name with a line break", () => {
  const exprs = Object.entries(rules).filter(([, v]) => v instanceof RegExp) as [string, RegExp][];
  expect(exprs.length).toBeGreaterThan(3);
  expect(
    exprs.filter(([, r]) => /[^\\]\./.test(r.source) && !r.flags.includes("s")).map(([n]) => n),
  ).toEqual([]);
});

it("a file inside a secret folder stays secret when its name has a line break", () => {
  expect(rules.ASK_SECRET_FOLDER_RE.test(".ssh/a\nb")).toBe(true);
  expect(rules.ASK_SECRET_PATH_RE.test(".git/a\nb")).toBe(true);
});
