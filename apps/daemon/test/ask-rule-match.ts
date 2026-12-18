// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ASK_DENY_READS } from "../src/tasks/ask-claude.js";

const globRe = (g: string): string =>
  g
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*|\*/g, (m) => (m === "**" ? ".*" : "[^/]*"))
    .replace(/\?/g, "[^/]");

export function ruleMatcher(rules: readonly string[] = ASK_DENY_READS): (rel: string) => boolean {
  const res = rules.flatMap((r) => {
    const any = /^Read\(\*\*\/(.+)\)$/.exec(r)?.[1];
    if (any) return [new RegExp(`(^|/)${globRe(any)}$`, "i")];
    const top = /^Read\(\.\/(.+)\)$/.exec(r)?.[1];
    return top ? [new RegExp(`^${globRe(top)}$`, "i")] : [];
  });
  return (rel) => res.some((re) => re.test(rel));
}

export const deniedByAskRules = ruleMatcher();
