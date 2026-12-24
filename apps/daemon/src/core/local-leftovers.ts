// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { anchorRoot } from "../session-bind/roster-anchor.js";
import { approverPinFor } from "../session-bind/approver-pin.js";
import { hostRulesWitnessFile } from "../session-bind/host-rules.js";
import { hostWatchWitnessFile } from "../session-bind/host-watch.js";
import { hostMeasuredWitnessFile } from "../session-bind/host-measured.js";
import { ledgerMarkFile, lineageFile } from "../team/supervisor-team.js";
import { CLI_HOMES_FOLDER, aiWorkRoot, legacyCliHomesRoot } from "./host-paths.js";
import { ASK_FORKS_FOLDER, FRIEND_RUNS_FOLDER, purgeForkIn } from "../tasks/host-facts.js";

const ID = /^[0-9a-f-]{36}$/;

export function askForkIdsOf(agentDir: string): { ids: string[]; unreadable: boolean } {
  const file = path.join(agentDir, "store.db");
  try {
    fs.lstatSync(file);
  } catch (e) {
    return { ids: [], unreadable: (e as NodeJS.ErrnoException).code !== "ENOENT" };
  }
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const has = (t: string) =>
      db!.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !==
      undefined;
    const ids = new Set<string>();
    if (has("task_fork"))
      for (const r of db.prepare("SELECT native_child_id AS id FROM task_fork").all() as Array<{
        id: string;
      }>)
        ids.add(r.id);
    if (has("task"))
      for (const r of db
        .prepare(
          "SELECT native_child_id AS id FROM task WHERE lane IN ('fork', 'owner_copy') AND native_child_id IS NOT NULL",
        )
        .all() as Array<{ id: string }>)
        ids.add(r.id);
    for (const t of ["sessions", "wake_runs"])
      if (has(t))
        for (const r of db
          .prepare(
            `SELECT session_id AS id FROM ${t} WHERE cli = 'claude' AND session_id IS NOT NULL`,
          )
          .all() as Array<{ id: string }>)
          ids.add(r.id);
    return { ids: [...ids].filter((i) => ID.test(i)), unreadable: false };
  } catch {
    return { ids: [], unreadable: true };
  } finally {
    db?.close();
  }
}

export function purgeAskForks(claudeDir: string, ids: readonly string[]): string[] {
  return ids.filter((id) => !purgeForkIn(claudeDir, id, undefined));
}

export function removeAskForksFolder(claudeDir: string): string[] {
  return removeFolders(
    [ASK_FORKS_FOLDER, FRIEND_RUNS_FOLDER].map((f) => path.join(claudeDir, "projects", f)),
  );
}

export function removeFolders(dirs: readonly string[]): string[] {
  return dirs.filter((dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return false;
    } catch {
      return true;
    }
  });
}

export function removeCliHomes(workspacesRoot: string, handle: string, deviceId: string): string[] {
  const targets: Array<[string, string]> = [];
  const own = aiWorkRoot(workspacesRoot, handle);
  if (own !== undefined) targets.push([own, path.join(own, CLI_HOMES_FOLDER)]);
  if (/^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/.test(deviceId)) {
    const legacy = legacyCliHomesRoot(workspacesRoot);
    targets.push([legacy, path.join(legacy, deviceId)]);
  }
  const failed: string[] = [];
  for (const [parent, dir] of targets) {
    try {
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) {
        if (st.isSymbolicLink()) fs.unlinkSync(dir);
        continue;
      }
      const rel = path.relative(fs.realpathSync(parent), fs.realpathSync(dir));
      if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
        failed.push(dir);
        continue;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") failed.push(dir);
    }
  }
  return failed;
}

export function removeMarksOf(actorId: string, o: { env?: NodeJS.ProcessEnv } = {}): string[] {
  const root = anchorRoot({ env: o.env });
  if (!root) return [];
  const failed: string[] = [];
  const prefixes: Array<[string, string]> = [
    ["roster-hwm", `${actorId.toLowerCase().replace(/[^a-z0-9.-]/g, "_")}.`],
    ["policy-anchor", `${actorId.toLowerCase().replace(/[^a-z0-9-]/g, "_")}.`],
    ["team-anchor", `${actorId.toLowerCase().replace(/[^a-z0-9-]/g, "_")}.`],
  ];
  for (const [folder, prefix] of prefixes) {
    const dir = path.join(root, folder);
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") failed.push(dir);
      continue;
    }
    for (const n of names) {
      if (!n.startsWith(prefix)) continue;
      try {
        fs.rmSync(path.join(dir, n), { force: true });
      } catch {
        failed.push(path.join(dir, n));
      }
    }
  }
  return failed;
}

export function homeStateFiles(home: string, o: { env?: NodeJS.ProcessEnv } = {}): string[] {
  const env = o.env ?? process.env;
  const root = anchorRoot({ env });
  if (!root) return [];
  const spellings = new Set([home, path.resolve(home)]);
  try {
    spellings.add(fs.realpathSync(home));
  } catch {
  }
  const out = [...spellings].flatMap((h) => [
    hostRulesWitnessFile(h, root),
    hostWatchWitnessFile(h, root),
    hostMeasuredWitnessFile(h, root),
  ]);
  for (const f of [...spellings].flatMap((h) => [ledgerMarkFile(h, env), lineageFile(h, env)]))
    if (f) out.push(f, ...(f.endsWith(".db") ? [`${f}-wal`, `${f}-shm`, `${f}-journal`] : []));
  let ais: string[] = [];
  try {
    ais = fs
      .readdirSync(path.join(home, "agents"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(home, "agents", e.name));
  } catch {
  }
  for (const dir of ais) out.push(...approverPinFor(dir, { env }).places.slice(1));
  return out;
}

export function removeHomeStateFiles(files: readonly string[]): string[] {
  const failed: string[] = [];
  for (const f of files)
    try {
      fs.rmSync(f, { force: true });
    } catch {
      failed.push(f);
    }
  return failed;
}

export function finishDelete(root: string): { path: string; code: string } | undefined {
  const failed = (e: unknown) => {
    const code = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
    return code === "ENOENT" ? undefined : { path: root, code };
  };
  try {
    if (!fs.lstatSync(root).isDirectory()) fs.unlinkSync(root);
    else {
      for (const n of fs.readdirSync(root).sort()) {
        const stuck = finishDelete(path.join(root, n));
        if (!stuck) continue;
        try {
          fs.accessSync(root, fs.constants.W_OK);
        } catch {
          return { path: root, code: stuck.code };
        }
        return stuck;
      }
      fs.rmdirSync(root);
    }
  } catch (e) {
    return failed(e);
  }
  return undefined;
}
