// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { driveAway, gone, movedNote } from "../core/drive.js";
import { assertNoLinkOnTheWay } from "../core/path-identity.js";
import { updateFile, bomOf, withoutBom } from "../core/replace-file.js";
import { errorMessage } from "../core/util.js";

export const PRE_ALLOWED_TOOLS = [
  "mcp__baoboo__im_whoami",
  "mcp__baoboo__im_bind_session",
  "mcp__baoboo__im_binding_status",
] as const;

const RECORD = "claude-preallow.json";

export interface PreAllowEntry {
  file: string;
  createdFile: boolean;
  rules: string[];
}

const recordFile = (home: string): string => path.join(home, RECORD);
export const preAllowRecordFile = recordFile;

function entryOf(r: unknown): PreAllowEntry | undefined {
  if (!r || typeof r !== "object") return undefined;
  const e = r as Partial<PreAllowEntry>;
  if (typeof e.file !== "string" || !Array.isArray(e.rules)) return undefined;
  const rules = e.rules.filter((x): x is string =>
    (PRE_ALLOWED_TOOLS as readonly string[]).includes(String(x)),
  );
  return { file: path.resolve(e.file), createdFile: e.createdFile === true, rules };
}

function readRecord(home: string): PreAllowEntry[] | undefined {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(home), "utf8")) as { files?: unknown };
    const list = Array.isArray(r.files) ? r.files : [r];
    const entries = list.map(entryOf).filter((e): e is PreAllowEntry => e !== undefined);
    return entries.length > 0 ? entries : undefined;
  } catch {
    return undefined;
  }
}

function writeRecord(home: string, files: PreAllowEntry[]): void {
  if (files.length === 0) {
    fs.rmSync(recordFile(home), { force: true });
    return;
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(recordFile(home), JSON.stringify({ files }, null, 2) + "\n", { mode: 0o600 });
}

type Json = Record<string, unknown>;

function readSettings(file: string): { doc: Json; existed: boolean } | undefined {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { doc: {}, existed: false } : undefined;
  }
  return parseSettings(raw);
}

function parseSettings(raw: string | undefined): { doc: Json; existed: boolean } | undefined {
  if (raw === undefined) return { doc: {}, existed: false };
  try {
    const v = raw.trim() ? (JSON.parse(withoutBom(raw)) as unknown) : {};
    return v && typeof v === "object" && !Array.isArray(v)
      ? { doc: v as Json, existed: true }
      : undefined;
  } catch {
    return undefined;
  }
}

const permsOf = (doc: Json): Json =>
  (doc.permissions && typeof doc.permissions === "object" && !Array.isArray(doc.permissions)
    ? doc.permissions
    : {}) as Json;

export type PreAllowResult = "added" | "already" | "unreadable";

export function preAllowSetupTools(home: string, settingsFile: string): PreAllowResult {
  if (!readSettings(settingsFile)) return "unreadable";
  assertNoLinkOnTheWay(settingsFile, "Claude Code's settings file");
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  const file = path.resolve(settingsFile);
  return updateFile<PreAllowResult>(settingsFile, (raw) => {
    const s = parseSettings(raw);
    if (!s) return { next: undefined, result: "unreadable" };
    const perms = permsOf(s.doc);
    const allow = Array.isArray(perms.allow) ? (perms.allow as unknown[]) : [];
    const added = PRE_ALLOWED_TOOLS.filter((r) => !allow.includes(r));
    if (added.length === 0) return { next: undefined, result: "already" };
    if (s.doc.permissions !== undefined && perms !== s.doc.permissions)
      return { next: undefined, result: "unreadable" };
    if (perms.allow !== undefined && !Array.isArray(perms.allow))
      return { next: undefined, result: "unreadable" };
    const entries = readRecord(home) ?? [];
    const prev = entries.find((e) => e.file === file);
    const entry: PreAllowEntry = {
      file,
      createdFile: prev ? prev.createdFile : !s.existed,
      rules: [...new Set([...(prev ? prev.rules : []), ...added])],
    };
    writeRecord(home, [...entries.filter((e) => e !== prev), entry]);
    s.doc.permissions = { ...perms, allow: [...allow, ...added] };
    return { next: bomOf(raw ?? "") + JSON.stringify(s.doc, null, 2) + "\n", result: "added" };
  });
}

function removeFrom(rec: PreAllowEntry): boolean {
  assertNoLinkOnTheWay(rec.file, "Claude Code's settings file");
  if (!fs.lstatSync(rec.file, { throwIfNoEntry: false })) return !driveAway(rec.file);
  return updateFile(rec.file, (raw) => {
    const s = parseSettings(raw);
    if (!s) return { next: undefined, result: false };
    const perms = permsOf(s.doc);
    if (!Array.isArray(perms.allow)) return { next: undefined, result: true };
    const allow = perms.allow.filter((x) => !rec.rules.includes(String(x)));
    if (allow.length === perms.allow.length) return { next: undefined, result: true };
    if (allow.length > 0) perms.allow = allow;
    else delete perms.allow;
    if (Object.keys(perms).length > 0) s.doc.permissions = perms;
    else delete s.doc.permissions;
    if (Object.keys(s.doc).length === 0 && rec.createdFile)
      return { next: undefined, remove: true, result: true };
    return { next: bomOf(raw ?? "") + JSON.stringify(s.doc, null, 2) + "\n", result: true };
  });
}

export function adoptPreAllowed(home: string, owed: PreAllowEntry[]): void {
  if (owed.length === 0) return;
  const entries = readRecord(home) ?? [];
  for (const o of owed) {
    const e = entries.find((x) => x.file === o.file);
    if (e) e.rules = [...new Set([...e.rules, ...o.rules])];
    else entries.push(o);
  }
  writeRecord(home, entries);
}

export const preAllowedLeft = (home: string): PreAllowEntry[] => readRecord(home) ?? [];

export function removePreAllowed(entry: PreAllowEntry): boolean {
  try {
    return removeFrom(entry);
  } catch {
    return false;
  }
}

export function removePreAllowedTools(home: string): string | undefined {
  const entries = readRecord(home);
  if (!entries) return undefined;
  const left: PreAllowEntry[] = [];
  const warnings: string[] = [];
  for (const entry of entries) {
    let detail = "";
    try {
      const lost = gone(entry.file);
      if (removeFrom(entry)) {
        if (lost)
          warnings.push(
            movedNote([
              `${entry.file}: remove these permission entries: ${entry.rules.join(", ")}.`,
            ]),
          );
        continue;
      }
    } catch (error) {
      detail = ` ${errorMessage(error)}`;
    }
    left.push(entry);
    warnings.push(
      `Baoboo couldn't check or remove its rules in ${entry.file}. Open Claude Code's settings and remove these entries if present: ${entry.rules.join(", ")}.${detail}`,
    );
  }
  try {
    writeRecord(home, left);
  } catch (error) {
    warnings.push(
      `Baoboo couldn't update its record of Claude Code permission entries. ${errorMessage(error)}`,
    );
  }
  if (warnings.length > 0) return warnings.join("\n");
  return "The permission entries Baoboo added are off the recorded lists. Check Claude Code's permission settings to see when it asks.";
}
