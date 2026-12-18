// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { versionVerdict, type HostRules } from "../session-bind/host-rules.js";

export const UNLISTED_FILE = "host-versions-unlisted.json";
export const UNLISTED_FRESH_MS = 2 * 60 * 60_000;
const RENEW_MS = 10 * 60_000;
const MAX_ENTRIES = 16;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

const FileSchema = z.object({
  v: z.literal(1),
  seen: z.record(z.string().regex(VERSION), z.number().int().nonnegative()),
});

function read(home: string): Record<string, number> {
  try {
    const parsed = FileSchema.safeParse(
      JSON.parse(fs.readFileSync(path.join(home, UNLISTED_FILE), "utf8")),
    );
    return parsed.success ? parsed.data.seen : {};
  } catch {
    return {};
  }
}

export function noteUnlistedVersion(
  home: string,
  version: string | undefined,
  rules: HostRules,
  now: number = Date.now(),
): boolean {
  if (!version || !VERSION.test(version)) return false;
  if (versionVerdict(rules, "registry", version) === "listed") return false;
  try {
    const seen = read(home);
    const at = seen[version];
    if (at !== undefined && now - at < RENEW_MS && at <= now) return false;
    const kept = Object.entries(seen)
      .filter(([v, t]) => v !== version && now - t < UNLISTED_FRESH_MS)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_ENTRIES - 1);
    const next = { v: 1 as const, seen: Object.fromEntries([[version, now], ...kept]) };
    fs.mkdirSync(home, { recursive: true });
    const file = path.join(home, UNLISTED_FILE);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

export function unlistedVersionsSeen(
  home: string,
  rules: HostRules,
  now: number = Date.now(),
): string[] {
  return Object.entries(read(home))
    .filter(
      ([v, t]) =>
        t <= now + 60_000 &&
        now - t < UNLISTED_FRESH_MS &&
        versionVerdict(rules, "registry", v) !== "listed",
    )
    .map(([v]) => v)
    .sort();
}
