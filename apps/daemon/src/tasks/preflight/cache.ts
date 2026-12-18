// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveExecutable } from "../../core/host-paths.js";

export type PreflightResult = "passed" | "failed" | "not_passed";

const EntrySchema = z.object({
  result: z.enum(["passed", "failed", "not_passed"]),
  at: z.number().int().nonnegative(),
  detail: z.string().max(80).optional(),
  tries: z.number().int().positive().max(1000).optional(),
  serial: z.number().int().nonnegative().optional(),
  resetsAt: z.string().max(40).optional(),
  local: z
    .object({
      kinds: z.array(z.string().max(80)).max(64),
      program: z
        .object({
          path: z.string().max(4096),
          ino: z.number().nonnegative(),
          mtimeMs: z.number().nonnegative(),
        })
        .optional(),
    })
    .optional(),
});
export type PreflightEntry = z.infer<typeof EntrySchema>;
const FileSchema = z.object({ v: z.literal(1), entries: z.record(z.string(), EntrySchema) });

export const NOT_PASSED_RETRY_MS = 30 * 60_000;
export const RETRY_STEPS_MS: readonly number[] = [
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
  NOT_PASSED_RETRY_MS,
];
export const FORMAT_NOT_LEARNED = "format_not_learned";
export function retryDue(e: PreflightEntry, now: number, serial: number): boolean {
  if (e.detail === FORMAT_NOT_LEARNED) return e.serial === undefined || e.serial !== serial;
  const resets = e.resetsAt ? Date.parse(e.resetsAt) : NaN;
  if (!Number.isNaN(resets)) return now >= resets;
  const step =
    RETRY_STEPS_MS[Math.min((e.tries ?? RETRY_STEPS_MS.length) - 1, RETRY_STEPS_MS.length - 1)]!;
  return now - e.at >= step;
}
const MAX_ENTRIES = 200;

export interface PreflightKey {
  host: string;
  version: string;
  level: string;
  program: string;
  shape: string;
  rev: number;
}
export const keyOf = (k: PreflightKey): string =>
  [k.host, k.version, k.level, k.program, k.shape, `r${k.rev}`].join("|");

export class PreflightCache {
  constructor(private readonly file: string) {}

  private read(): Record<string, PreflightEntry> {
    try {
      const j = FileSchema.safeParse(JSON.parse(fs.readFileSync(this.file, "utf8")));
      return j.success ? j.data.entries : {};
    } catch {
      return {};
    }
  }

  get(k: PreflightKey): PreflightEntry | undefined {
    return this.read()[keyOf(k)];
  }

  remove(k: PreflightKey): void {
    const all = this.read();
    if (!(keyOf(k) in all)) return;
    delete all[keyOf(k)];
    this.write(all);
  }

  put(k: PreflightKey, e: PreflightEntry): void {
    this.write({ ...this.read(), [keyOf(k)]: e });
  }

  private write(all: Record<string, PreflightEntry>): void {
    const kept = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_ENTRIES);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries: Object.fromEntries(kept) }), {
      mode: 0o600,
    });
    fs.renameSync(tmp, this.file);
  }
}

export function programId(bin: string, envPath: string | undefined): string | undefined {
  const hit = bin.includes("/") ? bin : resolveExecutable(bin, { PATH: envPath ?? "" });
  const candidates = hit ? [hit] : [];
  for (const c of candidates) {
    try {
      const real = fs.realpathSync(c);
      const st = fs.statSync(real, { bigint: true });
      if (st.isFile()) return [real, st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
    } catch {
    }
  }
  return undefined;
}
