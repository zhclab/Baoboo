// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import type { ParsedRun, TokenUsage } from "../headless/cli-types.js";
import type { Extract, OutputRules } from "./spec.js";

export interface Captured {
  stdout: string;
  stderr: string;
}

export function getPath(v: unknown, p: string): unknown {
  const steps = p.match(/[^.[\]]+|\[-?\d+\]/g) ?? [];
  let cur: unknown = v;
  for (const s of steps) {
    if (cur === null || cur === undefined) return undefined;
    if (s.startsWith("[")) {
      if (!Array.isArray(cur)) return undefined;
      const i = Number(s.slice(1, -1));
      cur = cur[i < 0 ? cur.length + i : i];
    } else {
      if (typeof cur !== "object" || Array.isArray(cur)) return undefined;
      cur = (cur as Record<string, unknown>)[s];
    }
  }
  return cur;
}

function matches(o: unknown, match: Extract["match"]): boolean {
  if (!match) return true;
  return Object.entries(match).every(([k, want]) => getPath(o, k) === want);
}

function parseJsonDocs(text: string): unknown[] {
  const t = text.trim();
  try {
    return [JSON.parse(t)];
  } catch {
  }
  const out: unknown[] = [];
  for (const line of t.split("\n")) {
    const l = line.trim();
    if (!l.startsWith("{") && !l.startsWith("[")) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
    }
  }
  return out;
}

export function extractValue(
  e: Extract,
  cap: Captured,
  vars: { file?: (t: string) => string } = {},
): string | number | boolean | undefined {
  let text: string;
  if (e.from === "file") {
    try {
      text = fs.readFileSync(vars.file ? vars.file(e.file!) : e.file!, "utf8");
    } catch {
      return undefined;
    }
  } else text = e.from === "stderr" ? cap.stderr : cap.stdout;

  if (e.kind === "regex") {
    let re: RegExp;
    try {
      re = new RegExp(e.regex!, "g");
    } catch {
      return undefined;
    }
    const all = [...text.matchAll(re)];
    const m = e.pick === "first" ? all[0] : all[all.length - 1];
    return m?.[e.group];
  }
  const docs = parseJsonDocs(text);
  const found: unknown[] = [];
  for (const d of docs) {
    const candidates = Array.isArray(d) && e.match ? d : [d];
    for (const c of candidates) {
      if (!matches(c, e.match)) continue;
      const v = getPath(c, e.path!);
      if (v !== undefined && v !== null) found.push(v);
    }
  }
  if (e.pick === "sum") {
    const nums = found
      .map((x) => (typeof x === "number" ? x : Number(x)))
      .filter((x) => Number.isFinite(x));
    return nums.length ? nums.reduce((a, b) => a + b, 0) : undefined;
  }
  const v = e.pick === "first" ? found[0] : found[found.length - 1];
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : undefined;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v)
    ? v
    : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))
      ? Number(v)
      : undefined;

export function parseRun(
  rules: OutputRules,
  cap: Captured,
  vars: { file?: (t: string) => string } = {},
): ParsedRun {
  const sid = rules.session_id ? extractValue(rules.session_id, cap, vars) : undefined;
  let usage: TokenUsage | undefined;
  if (rules.usage) {
    const u: TokenUsage = {};
    for (const k of [
      "input_tokens",
      "output_tokens",
      "cached_input_tokens",
      "reasoning_tokens",
      "cost_usd",
    ] as const) {
      const rule = rules.usage[k];
      const n = rule ? num(extractValue(rule, cap, vars)) : undefined;
      if (n !== undefined) u[k] = n;
    }
    if (Object.keys(u).length > 0) usage = u;
  }
  let failed = false;
  if (rules.status) {
    const s = extractValue(rules.status.extract, cap, vars);
    if (s !== undefined && !rules.status.ok.includes(s)) failed = true;
  }
  const msg = rules.error_message ? extractValue(rules.error_message, cap, vars) : undefined;
  if (msg !== undefined && rules.status === undefined && String(msg).length > 0) failed = true;
  return {
    sessionId: sid === undefined ? undefined : String(sid),
    failed,
    error: failed && msg !== undefined ? String(msg).slice(0, 500) : undefined,
    usage,
  };
}
