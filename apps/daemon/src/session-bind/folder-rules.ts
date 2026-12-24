// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { withFileLock } from "../core/lock.js";
import { updateFile } from "../core/replace-file.js";
import { homeRecords } from "../core/session-claims.js";

export const FOLDER_RULES_FILE = "folder-rules.json";
const LOCK_FILE = "folder-rules.lock";
const GRACE_MS = 2 * 60_000;

export interface RulesContext {
  home: string;
  ai: string;
}

interface Holder {
  ai: string;
  at: string;
}
export interface FolderEntry {
  added: string[];
  createdFile: boolean;
  createdDir?: boolean;
  holders: Holder[];
}
interface Ledger {
  v: 1;
  files: Record<string, FolderEntry>;
}

type LeaveResult =
  | { keep: true }
  | { keep: false; rules: string[]; createdFile: boolean; createdDir?: boolean }
  | undefined;

const empty = (): Ledger => ({ v: 1, files: {} });

function parse(raw: string | undefined): Ledger {
  if (!raw?.trim()) return empty();
  try {
    const d = JSON.parse(raw) as Ledger;
    return d && d.v === 1 && d.files && typeof d.files === "object" ? d : empty();
  } catch {
    return empty();
  }
}

export function withLedger<T>(
  ctx: RulesContext,
  fn: (l: Ledger) => { next?: Ledger; result: T },
): T {
  const ledgerFile = path.join(ctx.home, FOLDER_RULES_FILE);
  return withFileLock(
    path.join(ctx.home, LOCK_FILE),
    () =>
      updateFile<T>(
        ledgerFile,
        (raw) => {
          const r = fn(parse(raw));
          return {
            next: r.next ? JSON.stringify(r.next, null, 2) + "\n" : undefined,
            result: r.result,
          };
        },
        { newMode: 0o600 },
      ),
    5_000,
  );
}

export function joinFolder(
  ctx: RulesContext,
  file: string,
  added: readonly string[],
  existed: boolean,
  madeDir = false,
): void {
  withLedger(ctx, (l) => {
    const e = l.files[file] ?? { added: [], createdFile: !existed, holders: [] };
    e.added = [...new Set([...e.added, ...added])];
    if (madeDir) e.createdDir = true;
    e.holders = [
      ...e.holders.filter((h) => h.ai !== ctx.ai),
      { ai: ctx.ai, at: new Date().toISOString() },
    ];
    l.files[file] = e;
    return { next: l, result: undefined };
  });
}

export function leaveFolder(ctx: RulesContext, file: string): LeaveResult {
  return withLedger<LeaveResult>(ctx, (l) => {
    const e = l.files[file];
    if (!e) return { result: undefined };
    const others = e.holders.filter((h) => h.ai !== ctx.ai);
    const records = others.length ? homeRecords(ctx.home) : undefined;
    const live = others.filter((h) => {
      if (Date.now() - Date.parse(h.at) < GRACE_MS) return true;
      return records?.binding(h.ai) !== null;
    });
    if (live.length > 0) {
      e.holders = live;
      return { next: l, result: { keep: true as const } };
    }
    delete l.files[file];
    return {
      next: l,
      result: {
        keep: false as const,
        rules: e.added,
        createdFile: e.createdFile,
        createdDir: e.createdDir,
      },
    };
  });
}

export function folderEntry(ctx: RulesContext, file: string): FolderEntry | undefined {
  return withLedger(ctx, (l) => ({ result: l.files[file] }));
}

export function handOverRules(ctx: RulesContext, file: string, rules: readonly string[]): void {
  withLedger(ctx, (l) => {
    const e = l.files[file];
    if (!e) return { result: undefined };
    e.added = [...new Set([...e.added, ...rules])];
    return { next: l, result: undefined };
  });
}
