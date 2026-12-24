// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import { homeRecords } from "../core/session-claims.js";
import { replaceFile } from "../core/replace-file.js";
import path from "node:path";
import {
  HOST_CONFIG_KEYS,
  canonicalPath,
  defaultHostConfig,
  relocatedHostStateFolders,
  isHostConfigKey,
  locateHostConfig,
  sameLocation,
  type HostConfigKey,
  type HostLocation,
} from "../core/host-config.js";

export const HOST_FILE_ENV = "BAOBOO_HOST_FILE";
export const ENTRY_ID_ENV = "BAOBOO_ENTRY_ID";

export function entryLaunchId(c: { command: unknown; args: unknown; env?: unknown }): string {
  const env: Record<string, unknown> = {
    ...((c.env as Record<string, unknown> | undefined) ?? {}),
  };
  delete env[ENTRY_ID_ENV];
  const sorted = Object.fromEntries(
    Object.keys(env)
      .sort()
      .map((k) => [k, env[k]]),
  );
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([c.command, c.args, sorted]))
    .digest("hex")
    .slice(0, 24);
}
const FILE = "host-locations.json";

export interface WrittenRecord {
  key: HostConfigKey;
  file: string;
  dir?: string;
  via: HostLocation["via"];
  at: string;
  real?: string[];
}
export interface SeenRecord {
  key: HostConfigKey;
  file: string;
  at: string;
  session?: string;
  entry?: string;
}
interface State {
  written: WrittenRecord[];
  seen: SeenRecord[];
}

const fileOf = (baobooHome: string): string => path.join(baobooHome, FILE);
export const hostLocationsFile = fileOf;

function valid(x: unknown): x is { key: HostConfigKey; file: string } {
  const r = x as { key?: unknown; file?: unknown } | null;
  return !!r && isHostConfigKey(r.key) && typeof r.file === "string" && path.isAbsolute(r.file);
}

export function readHostLocations(baobooHome: string): State {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(baobooHome), "utf8")) as Partial<State>;
    return {
      written: (Array.isArray(j.written) ? j.written : []).filter(valid) as WrittenRecord[],
      seen: (Array.isArray(j.seen) ? j.seen : []).filter(valid) as SeenRecord[],
    };
  } catch {
    return { written: [], seen: [] };
  }
}

function save(baobooHome: string, s: State): void {
  fs.mkdirSync(baobooHome, { recursive: true, mode: 0o700 });
  const f = fileOf(baobooHome);
  replaceFile(f, JSON.stringify(s, null, 2) + "\n");
}

const sameFile = (a: { key: string; file: string }, b: { key: string; file: string }): boolean =>
  a.key === b.key && canonicalPath(a.file) === canonicalPath(b.file);

export function recordWritten(baobooHome: string, loc: HostLocation, now = new Date()): void {
  const s = readHostLocations(baobooHome);
  const real = new Set(s.written.filter((w) => sameFile(w, loc)).flatMap((w) => w.real ?? []));
  if (canonicalPath(loc.file) !== path.resolve(loc.file)) real.add(canonicalPath(loc.file));
  s.written = s.written.filter((w) => !sameFile(w, loc));
  s.written.push({
    key: loc.key,
    file: loc.file,
    ...(loc.dir ? { dir: loc.dir } : {}),
    via: loc.via,
    at: now.toISOString(),
    ...(real.size ? { real: [...real] } : {}),
  });
  save(baobooHome, s);
}

export function leftBehind(baobooHome: string, loc: HostLocation): string[] {
  return readHostLocations(baobooHome)
    .written.filter((w) => sameFile(w, loc))
    .flatMap((w) => w.real ?? [])
    .filter((f) => path.isAbsolute(f) && canonicalPath(f) !== canonicalPath(loc.file));
}

export function recordRemoved(baobooHome: string, loc: HostLocation): void {
  const s = readHostLocations(baobooHome);
  const n = s.written.length + s.seen.length;
  s.written = s.written.filter((w) => !sameFile(w, loc));
  s.seen = s.seen.filter((w) => !sameFile(w, loc));
  if (s.written.length + s.seen.length !== n) save(baobooHome, s);
}

export function recordSeen(
  baobooHome: string,
  seen: { key: HostConfigKey; file: string; session?: string; entry?: string },
  now = new Date(),
): void {
  const s = readHostLocations(baobooHome);
  s.seen = s.seen.filter(
    (x) => !(sameFile(x, seen) && x.session === seen.session && x.entry === seen.entry),
  );
  s.seen.push({
    key: seen.key,
    file: seen.file,
    at: now.toISOString(),
    ...(seen.session ? { session: seen.session } : {}),
    ...(seen.entry ? { entry: seen.entry } : {}),
  });
  s.seen = s.seen.slice(-50);
  save(baobooHome, s);
}

export function seenFromToolEnv(
  env: NodeJS.ProcessEnv,
  home: string,
): { key: HostConfigKey; file: string; session?: string; entry?: string } | undefined {
  const session = env.CLAUDE_CODE_SESSION_ID || undefined;
  const named = env[HOST_FILE_ENV];
  const entry = env[ENTRY_ID_ENV] || undefined;
  if (named && path.isAbsolute(named)) {
    const key = keyOfFile(named, env, home);
    if (key)
      return { key, file: named, ...(session ? { session } : {}), ...(entry ? { entry } : {}) };
  }
  if (env.CLAUDECODE || session) {
    const l = locateHostConfig("claudeCode", { env, home });
    return { key: "claudeCode", file: l.file, ...(session ? { session } : {}) };
  }
  return undefined;
}

function keyOfFile(file: string, env: NodeJS.ProcessEnv, home: string): HostConfigKey | undefined {
  const f = canonicalPath(file);
  for (const k of HOST_CONFIG_KEYS)
    for (const c of [locateHostConfig(k, { env, home }), defaultHostConfig(k, home)])
      if (canonicalPath(c.file) === f) return k;
  for (const k of ["claudeCode", "codex"] as const)
    if (path.basename(defaultHostConfig(k, home).file) === path.basename(f)) return k;
  return undefined;
}

export function knownLocations(
  key: HostConfigKey,
  o: { baobooHome?: string; env?: NodeJS.ProcessEnv; home?: string; cwd?: string },
): HostLocation[] {
  const out: HostLocation[] = [];
  const add = (l: HostLocation): void => {
    if (!out.some((x) => sameLocation(x, l))) out.push(l);
  };
  add(locateHostConfig(key, { env: o.env, home: o.home, cwd: o.cwd }));
  add(defaultHostConfig(key, o.home));
  if (o.baobooHome) {
    const s = readHostLocations(o.baobooHome);
    for (const r of [...s.written, ...s.seen])
      if (r.key === key) {
        const dir = "dir" in r && typeof r.dir === "string" ? r.dir : undefined;
        add(
          dir
            ? locateHostConfig(key, { home: o.home, configDir: dir })
            : { ...defaultHostConfig(key, o.home), file: r.file, via: "flag" },
        );
      }
  }
  return out;
}

export function lastSeen(
  baobooHome: string,
  loc: HostLocation,
  session?: string,
  entry?: string,
): string | undefined {
  const hits = readHostLocations(baobooHome).seen.filter(
    (s) =>
      sameFile(s, loc) &&
      (session === undefined || s.session === session) &&
      (entry === undefined || s.entry === entry),
  );
  return hits
    .map((h) => h.at)
    .sort()
    .pop();
}

export function knownHostStateFolders(
  baobooHome: string | undefined,
  env?: NodeJS.ProcessEnv,
): string[] {
  const out = new Set<string>(relocatedHostStateFolders(env));
  if (baobooHome) {
    for (const w of readHostLocations(baobooHome).written) if (w.dir) out.add(w.dir);
    try {
      for (const d of homeRecords(baobooHome).hostDirs?.() ?? []) out.add(d);
    } catch {
    }
  }
  return [...out];
}

export function restamped(
  before: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const env = before.env as Record<string, unknown> | undefined;
  const id = env?.[ENTRY_ID_ENV];
  if (
    typeof id !== "string" ||
    entryLaunchId(before as { command: unknown; args: unknown; env?: unknown }) !== id
  )
    return next;
  const nextEnv = { ...((next.env as Record<string, unknown> | undefined) ?? {}) };
  delete nextEnv[ENTRY_ID_ENV];
  return {
    ...next,
    env: {
      ...nextEnv,
      [ENTRY_ID_ENV]: entryLaunchId({ command: next.command, args: next.args, env: nextEnv }),
    },
  };
}
