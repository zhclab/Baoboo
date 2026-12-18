// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeJsonAtomic } from "./migrate/data-version.js";

export const OWNERS_FILE = ".owners.json";
export const QUARANTINE_REL = path.join("migration", "quarantine", "workspaces");
export const quarantineDir = (dataDir: string): string => path.join(dataDir, QUARANTINE_REL);

const MAX_OWNERS_BYTES = 1024 * 1024;
const Dec = z.string().regex(/^[0-9]{1,24}$/);

export const OwnerEntrySchema = z
  .object({
    name: z.string().min(1).max(255),
    dev: Dec,
    ino: Dec,
    ai_device_id: z.string().min(1).max(64),
    ai_actor_id: z.string().min(1).max(64),
  })
  .strict();
export type OwnerEntry = z.infer<typeof OwnerEntrySchema>;

export const OwnersSchema = z
  .object({ v: z.literal(1), entries: z.array(OwnerEntrySchema).max(100_000) })
  .strict();
export type Owners = z.infer<typeof OwnersSchema>;

export type OwnersRead =
  { kind: "absent" } | { kind: "ok"; record: Owners } | { kind: "damaged"; why: string };

export interface FolderIdent {
  dev: bigint;
  ino: bigint;
}
export const identKey = (i: FolderIdent): string => `${i.dev}:${i.ino}`;
export const entryKey = (e: Pick<OwnerEntry, "dev" | "ino">): string => `${e.dev}:${e.ino}`;

export const ownersPath = (rootReal: string): string => path.join(rootReal, OWNERS_FILE);

export function realRoot(workspacesDir: string): string | undefined {
  try {
    const r = fs.realpathSync(path.resolve(workspacesDir));
    return fs.statSync(r).isDirectory() ? r : undefined;
  } catch {
    return undefined;
  }
}

export function readOwnersAt(rootReal: string): OwnersRead {
  const file = ownersPath(rootReal);
  let fd: number;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "damaged", why: "could not be opened" };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { kind: "damaged", why: "is not a plain file" };
    if (st.nlink !== 1) return { kind: "damaged", why: "is linked to another file" };
    if (st.size > MAX_OWNERS_BYTES) return { kind: "damaged", why: "is too large" };
    const buf = Buffer.alloc(st.size);
    let n = 0;
    while (n < st.size) {
      const got = fs.readSync(fd, buf, n, st.size - n, n);
      if (got === 0) break;
      n += got;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(buf.subarray(0, n).toString("utf8"));
    } catch {
      return { kind: "damaged", why: "is cut short or damaged" };
    }
    const r = OwnersSchema.safeParse(raw);
    return r.success
      ? { kind: "ok", record: r.data }
      : { kind: "damaged", why: "does not have the expected fields" };
  } catch {
    return { kind: "damaged", why: "could not be read" };
  } finally {
    fs.closeSync(fd);
  }
}

export function readOwners(workspacesDir: string): OwnersRead {
  const root = realRoot(workspacesDir);
  if (root === undefined) {
    try {
      fs.lstatSync(path.resolve(workspacesDir));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    }
    return { kind: "damaged", why: "the work folder cannot be read" };
  }
  return readOwnersAt(root);
}

export function writeOwners(rootReal: string, record: Owners, env?: NodeJS.ProcessEnv): void {
  const file = ownersPath(rootReal);
  const parsed = OwnersSchema.parse(record);
  let before: Buffer | undefined;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile())
      throw new Error(
        `${file} is not a plain file (it may be a link or a folder), so Baoboo did not write to it. Move it somewhere else, then run:\n  baoboo migrate`,
      );
    before = fs.readFileSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  writeJsonAtomic(file, parsed, { crashName: "owners", env });
  const back = readOwnersAt(rootReal);
  if (back.kind === "ok" && JSON.stringify(back.record) === JSON.stringify(parsed)) return;
  if (before === undefined) fs.rmSync(file, { force: true });
  else writeJsonAtomic(file, JSON.parse(before.toString("utf8")) as unknown);
  throw new Error(
    `Baoboo couldn't save which old folders belong to which AI (the saved file ${back.kind === "damaged" ? back.why : "came back different"}), so it undid that save and left everything as it was`,
  );
}

export function lstatIdent(p: string): (FolderIdent & { st: fs.BigIntStats }) | undefined {
  try {
    const st = fs.lstatSync(p, { bigint: true });
    return { dev: st.dev, ino: st.ino, st };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

export function attributedIdents(
  rootReal: string,
  actorId: string | undefined,
): { kind: "absent" } | { kind: "known"; own: Set<string> } {
  const r = readOwnersAt(rootReal);
  if (r.kind === "absent") return { kind: "absent" };
  const own = new Set<string>();
  if (r.kind === "ok" && actorId)
    for (const e of r.record.entries)
      if (e.ai_actor_id.toLowerCase() === actorId.toLowerCase()) own.add(entryKey(e));
  return { kind: "known", own };
}

export function attributedFolderFor(
  workspacesDir: string,
  actorId: string | undefined,
  conversationId: string,
): string | undefined {
  if (!actorId) return undefined;
  const root = realRoot(workspacesDir);
  if (root === undefined) return undefined;
  const r = readOwnersAt(root);
  if (r.kind !== "ok") return undefined;
  for (const e of r.record.entries) {
    if (e.ai_actor_id.toLowerCase() !== actorId.toLowerCase() || e.name !== conversationId)
      continue;
    const p = path.join(root, e.name);
    let id: ReturnType<typeof lstatIdent>;
    try {
      id = lstatIdent(p);
    } catch {
      return undefined;
    }
    if (id && id.st.isDirectory() && identKey(id) === entryKey(e)) return p;
  }
  return undefined;
}


export interface OldWorkspaceEntries {
  deny: string[];
  read: string[];
  complete: boolean;
}

export function oldWorkspaceEntries(ai: {
  dataDir: string;
  workspacesDir: string;
  handle: string | undefined;
  actorId: string | undefined;
}): OldWorkspaceEntries {
  const fixed = [quarantineDir(ai.dataDir)];
  let rootReal = realRoot(ai.workspacesDir);
  const configured = path.resolve(ai.workspacesDir);
  const legacyHomes = path.join(path.dirname(rootReal ?? configured), "CliHomes");
  if (rootReal === undefined) {
    let missing = false;
    try {
      fs.lstatSync(configured);
    } catch (e) {
      missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (missing)
      return { deny: [...fixed, ownersPath(configured), legacyHomes], read: [], complete: true };
    return { deny: [...fixed, configured, legacyHomes], read: [], complete: false };
  }
  rootReal = rootReal.replace(/\/+$/, "") || "/";
  let names: string[];
  try {
    names = fs.readdirSync(rootReal);
  } catch {
    return { deny: [...fixed, rootReal, legacyHomes], read: [], complete: false };
  }
  const att = attributedIdents(rootReal, ai.actorId);
  const own = att.kind === "known" ? att.own : new Set<string>();
  const deny: string[] = [...fixed, ownersPath(rootReal), legacyHomes];
  const read: string[] = [];
  for (const n of names) {
    const p = path.join(rootReal, n);
    if (ai.handle !== undefined && n === ai.handle) {
      try {
        if (fs.lstatSync(p).isDirectory()) continue;
      } catch {
      }
    }
    let id: ReturnType<typeof lstatIdent>;
    try {
      id = lstatIdent(p);
    } catch {
      id = undefined;
    }
    if (id && id.st.isDirectory() && own.has(identKey(id))) read.push(p);
    else deny.push(p);
  }
  return { deny: [...new Set(deny)], read, complete: true };
}

export interface OldWorkspaceWhole {
  root: string;
  fixed: string[];
  complete: boolean;
}

export function oldWorkspaceWhole(ai: {
  dataDir: string;
  workspacesDir: string;
}): OldWorkspaceWhole {
  const configured = path.resolve(ai.workspacesDir);
  const real = realRoot(ai.workspacesDir);
  const root = real === undefined ? configured : real.replace(/\/+$/, "") || "/";
  const fixed = [
    quarantineDir(ai.dataDir),
    ownersPath(root),
    path.join(path.dirname(root), "CliHomes"),
  ];
  if (real !== undefined) return { root, fixed, complete: true };
  let missing = false;
  try {
    fs.lstatSync(configured);
  } catch (e) {
    missing = (e as NodeJS.ErrnoException).code === "ENOENT";
  }
  return { root, fixed, complete: missing };
}

export const migratedCliHomeMark = (aiCliHomesDir: string, host: string): string =>
  path.join(aiCliHomesDir, `.copied-by-update-${host}`);
