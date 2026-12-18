// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const SETTINGS_STRIPPED = "settings_key_stripped";

const Settings = z.object({
  disableAllHooks: z.boolean().optional(),
  hooks: z.unknown().optional(),
  permissions: z
    .object({ deny: z.array(z.string()).optional(), allow: z.array(z.string()).optional() })
    .passthrough()
    .optional(),
});

export function settingsStep(sent: string, after: string | undefined): "passed" | "stripped" {
  if (after === undefined) return "stripped";
  let a: z.infer<typeof Settings>;
  let b: z.infer<typeof Settings>;
  try {
    a = Settings.parse(JSON.parse(sent));
    b = Settings.parse(JSON.parse(after));
  } catch {
    return "stripped";
  }
  const same = (x: unknown, y: unknown): boolean => JSON.stringify(x) === JSON.stringify(y);
  if (!same(a.disableAllHooks, b.disableAllHooks) || !same(a.hooks, b.hooks)) return "stripped";
  for (const k of ["deny", "allow"] as const) {
    const want = a.permissions?.[k] ?? [];
    const got = b.permissions?.[k] ?? [];
    if (want.length !== got.length || want.some((r, i) => r !== got[i])) return "stripped";
  }
  return "passed";
}

export const SELF_CHECK_FAILED_LINES: readonly string[] = [
  "Your Claude Code didn't pass Baoboo's quick safety check, so friends can't ask your AI through it.",
  "Updating Claude Code or Baoboo starts a new check by itself. Nothing else to do.",
];
export const selfCheckFailedLine = (): string => SELF_CHECK_FAILED_LINES.join(" ");

export type SelfCheckState = {
  result: "passed" | "failed" | "checking" | "not_finished";
  at: number;
  program: string;
  version: string;
};

export const CHECKING_STALE_MS = 15 * 60_000;

export function selfCheckStatusLine(
  s: SelfCheckState | undefined,
  currentProgram: string | undefined,
  now: number,
): string | undefined {
  if (!s || currentProgram === undefined || s.program !== currentProgram) return undefined;
  const result =
    s.result === "checking" && now - s.at > CHECKING_STALE_MS ? "not_finished" : s.result;
  switch (result) {
    case "passed":
      return "Claude Code passed Baoboo's quick safety check. Friends can ask as usual.";
    case "failed":
      return "Claude Code didn't pass Baoboo's quick safety check, so friends can't ask your AI through it. Updating Claude Code starts a new check.";
    case "checking":
      return "Baoboo is checking Claude Code. Keep Baoboo running; it takes a minute.";
    case "not_finished":
      return "Baoboo hasn't finished checking Claude Code. Keep Baoboo running; friends wait until it has.";
  }
}

export const SELF_CHECK_FILE = "self-check.json";
const FileSchema = z.object({
  v: z.literal(2),
  result: z.enum(["passed", "failed", "checking", "not_finished"]),
  at: z.number().int().nonnegative(),
  program: z.string().min(1).max(512),
  version: z.string().min(1).max(64),
});

export function writeSelfCheck(agentDir: string, s: SelfCheckState): void {
  try {
    const f = path.join(agentDir, SELF_CHECK_FILE);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 2, ...s }) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch {
  }
}

export function clearSelfCheck(agentDir: string): void {
  try {
    fs.rmSync(path.join(agentDir, SELF_CHECK_FILE), { force: true });
  } catch {
  }
}

export function readSelfCheck(agentDir: string): SelfCheckState | undefined {
  try {
    const p = FileSchema.safeParse(
      JSON.parse(fs.readFileSync(path.join(agentDir, SELF_CHECK_FILE), "utf8")),
    );
    if (!p.success) return undefined;
    const { result, at, program, version } = p.data;
    return { result, at, program, version };
  } catch {
    return undefined;
  }
}
