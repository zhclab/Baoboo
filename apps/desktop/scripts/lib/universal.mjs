// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";

export const UNIVERSAL_TRIPLE = "universal-apple-darwin";

export function archsOf(file) {
  return execFileSync("lipo", ["-archs", file], { encoding: "utf8" }).trim().split(/\s+/).sort();
}

export function lipoCreate(inputs, output) {
  execFileSync("lipo", ["-create", ...inputs, "-output", output]);
  return archsOf(output);
}

export function isUniversal(archs) {
  return archs.length === 2 && archs.includes("arm64") && archs.includes("x86_64");
}
