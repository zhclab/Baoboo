// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { entryPresent, removeEntry } from "../adapters/connect.js";
import { getApp } from "../adapters/apps/index.js";
import { knownLocations, leftBehind, readHostLocations } from "../adapters/host-locations.js";
import {
  adoptPreAllowed,
  preAllowedLeft,
  removePreAllowed,
  type PreAllowEntry,
} from "../commands/preallow.js";
import {
  owedFiles,
  owedFixes,
  settleOwed,
  type OwedRestore,
} from "../session-bind/owed-restore.js";
import { driveAway, gone, movedNote, realFile } from "./drive.js";
import type { HostLocation } from "./host-config.js";
import { stateFolder } from "./host-paths.js";
import { boundFiles } from "./interrupted.js";
import { replaceFile } from "./replace-file.js";

export interface OwedTool {
  app: string;
  at: HostLocation;
}
export interface Owing {
  projects: OwedRestore[];
  tools: OwedTool[];
  rules: PreAllowEntry[];
}
export const nothingOwed = (): Owing => ({ projects: [], tools: [], rules: [] });
export const owes = (o: Owing): boolean => o.projects.length + o.tools.length + o.rules.length > 0;

export function owingFile(userHome: string, env: NodeJS.ProcessEnv, home: string): string {
  const key = createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 16);
  return path.join(stateFolder(userHome, process.platform, env), `removal-owed-${key}.json`);
}

const unique = <T>(list: T[], key: (x: T) => string = (x) => JSON.stringify(x)): T[] => [
  ...new Map(list.map((x) => [key(x), x])).values(),
];
const toolKey = (t: OwedTool): string => JSON.stringify([t.app, realFile(t.at.file)]);
export const merged = (a: Owing, b: Partial<Owing>): Owing => ({
  projects: unique([...a.projects, ...(b.projects ?? [])]),
  tools: unique([...a.tools, ...(b.tools ?? [])], toolKey),
  rules: unique([...a.rules, ...(b.rules ?? [])]),
});

export function readOwing(file: string): Owing | "unread" {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Owing>;
    if (![j.projects, j.tools, j.rules].every(Array.isArray)) return "unread";
    return j as Owing;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? nothingOwed() : "unread";
  }
}

export function writeOwing(file: string, o: Owing): void {
  if (!owes(o)) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, JSON.stringify(o, null, 2) + "\n");
}

export function holds(have: Owing, need: Owing): boolean {
  const ruleKeys = (o: Owing): string[] =>
    o.rules.flatMap((e) => e.rules.map((r) => JSON.stringify([e.file, r])));
  const projects = new Set(have.projects.map((x) => JSON.stringify(x)));
  const tools = new Set(have.tools.map(toolKey));
  const rules = new Set(ruleKeys(have));
  return (
    need.projects.every((x) => projects.has(JSON.stringify(x))) &&
    need.tools.every((t) => tools.has(toolKey(t))) &&
    ruleKeys(need).every((r) => rules.has(r))
  );
}

export function saveOwing(file: string, more: Owing): void {
  const was = readOwing(file);
  if (was === "unread") throw new Error(`${file} cannot be read`);
  writeOwing(file, merged(was, more));
  const now = readOwing(file);
  if (now === "unread" || !holds(now, more)) throw new Error(`${file} did not keep the list`);
}

export function toolsOwed(
  app: string,
  home: string,
  userHome: string,
  env: NodeJS.ProcessEnv,
): OwedTool[] {
  const t = getApp(app)?.config;
  if (!t) return [];
  return knownLocations(t.host, { baobooHome: home, env, home: userHome })
    .flatMap((at) => [...leftBehind(home, at).map((file) => ({ ...at, file })), at])
    .filter((at) => driveAway(at.file) || entryPresent(t, at.file) !== false)
    .map((at) => ({ app, at }));
}

const written = (apps: readonly string[], home: string, defaults = false): OwedTool[] => {
  const all = readHostLocations(home).written;
  return apps.flatMap((app) => {
    const host = getApp(app)?.config?.host;
    return all
      .filter((w) => w.key === host && (defaults || w.via !== "default"))
      .flatMap((w) =>
        [w.file, ...(defaults ? (w.real ?? []) : [])].map((file) => ({
          app,
          at: { key: w.key, file, via: w.via } as HostLocation,
        })),
      );
  });
};

export const toolsAway = (apps: readonly string[], home: string): OwedTool[] =>
  unique(
    written(apps, home, true).filter((t) => driveAway(t.at.file)),
    toolKey,
  );

const toolLine = (t: OwedTool): string => `${t.at.file}: delete the "baoboo" entry there.`;
const ruleLine = (r: PreAllowEntry): string =>
  `${r.file}: remove these permission entries: ${r.rules.join(", ")}.`;

export const toolsMoved = (apps: readonly string[], home: string): string[] =>
  written(apps, home)
    .filter((t) => gone(t.at.file) && !driveAway(t.at.file))
    .map(toolLine);

export const rulesOwed = (home: string): PreAllowEntry[] => preAllowedLeft(home);

function toolStillThere({ app, at }: OwedTool): boolean {
  const t = getApp(app)?.config;
  if (!t || driveAway(at.file)) return true;
  if (gone(at.file)) return false;
  try {
    if (entryPresent(t, at.file) === false) return false;
    removeEntry(t, { at });
    return entryPresent(t, at.file) !== false;
  } catch {
    return true;
  }
}

export function retryOwing(
  userHome: string,
  env: NodeJS.ProcessEnv,
  home: string,
  say: (line: string) => void = () => undefined,
): Owing {
  const file = owingFile(userHome, env, home);
  const was = readOwing(file);
  if (was === "unread" || !owes(was)) return nothingOwed();
  const bound = boundFiles(home);
  const moved: string[] = [];
  const projects = was.projects.flatMap((o) => {
    if (!bound || owedFiles([o]).some((f) => bound.has(f))) return [o];
    try {
      const r = settleOwed([o], undefined);
      moved.push(...owedFixes(r.moved).map((x) => `${x.file}: ${x.edit}`));
      return r.owed;
    } catch {
      return [o];
    }
  });
  const rules = was.rules.filter((r) => {
    const lost = gone(r.file);
    if (!removePreAllowed(r)) return true;
    if (lost) moved.push(ruleLine(r));
    return false;
  });
  const tools = was.tools.filter((t) => {
    if (toolStillThere(t)) return true;
    if (gone(t.at.file)) moved.push(toolLine(t));
    return false;
  });
  const now = { projects, tools, rules };
  try {
    writeOwing(file, now);
  } catch {
  }
  if (moved.length > 0) say(movedNote(moved));
  return now;
}

export function appConnected(
  userHome: string,
  env: NodeJS.ProcessEnv,
  home: string,
  app: string,
  at: HostLocation,
): void {
  try {
    const file = owingFile(userHome, env, home);
    const was = readOwing(file);
    if (was === "unread") return;
    const here = realFile(at.file);
    const tools = was.tools.filter((t) => t.app !== app || realFile(t.at.file) !== here);
    const rules = app === "claude-code" ? [] : was.rules;
    if (tools.length === was.tools.length && rules.length === was.rules.length) return;
    if (app === "claude-code") adoptPreAllowed(home, was.rules);
    writeOwing(file, { ...was, tools, rules });
  } catch {
  }
}

export const owingLines = (o: Owing): string[] => [
  ...new Set([
    ...owedFixes(o.projects).map((f) => `${f.file}: ${f.edit}`),
    ...o.tools.map(toolLine),
    ...o.rules.map(ruleLine),
  ]),
];
