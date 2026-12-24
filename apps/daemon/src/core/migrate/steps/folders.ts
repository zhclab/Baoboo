// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ActorRefSchema, MemberSchema } from "@baoboo/protocol";
import { ApiError } from "../../../api/errors.js";
import { AmbiguousPublicAiError, ConfigStore, selectAgent, workspacesDir } from "../../config.js";
import { acquireLock, holderLabel, readLock } from "../../lock.js";
import { crashPoint } from "../data-version.js";
import { readJournal, writeJournal } from "../journal.js";
import {
  aiWorkRoot,
  CLI_HOMES_FOLDER,
  conversationFolderName,
  DOWNLOADS_FOLDER,
  hostFolderName,
  isAiFolderName,
  expandHome,
  legacyCliHomesRoot,
} from "../../host-paths.js";
import {
  entryKey,
  identKey,
  lstatIdent,
  migratedCliHomeMark,
  quarantineDir,
  readOwnersAt,
  realRoot,
  writeOwners,
  type OwnerEntry,
} from "../../workspace-owners.js";
import { safeFilename } from "../../../mcp/files.js";
import { runnerLockPath, type MigrationStep, type StepContext } from "../runner.js";
import {
  aisOf,
  aiLabel,
  apiFor,
  kvOf,
  userHomeOf,
  withStoreRead,
  type AiRow,
  type StepDeps,
} from "./common.js";
import { escapesUp } from "../../paths.js";
import { writeAllSync } from "../../write-all.js";

export interface FolderDeps {
  rename?: (from: string, to: string) => void;
  afterCopy?: (partial: string, src: string) => void;
  afterHash?: (file: string) => void;
}

const ItemSchema = z
  .object({
    name: z.string().min(1).max(600),
    kind: z.enum(["conv", "download", "downloads", "other", "clihome"]),
    dev: z.string(),
    ino: z.string(),
    decision: z.enum(["attribute", "aside", "move", "copy", "assigned", "kept"]),
    ai_device_id: z.string().optional(),
    ai_actor_id: z.string().optional(),
    target: z.string().optional(),
    target_dev: z.string().optional(),
    target_ino: z.string().optional(),
    sha: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    size: z.number().int().min(0).optional(),
    members: z.array(z.string()).optional(),
    reason: z.string().max(300).optional(),
    told: z.boolean().optional(),
    kept_told: z.boolean().optional(),
  })
  .strict();
export type FolderItem = z.infer<typeof ItemSchema>;
export const FolderPlanSchema = z
  .object({
    v: z.literal(1),
    items: z.array(ItemSchema),
    told: z.array(z.string().max(1200)).optional(),
  })
  .strict();
export type FolderPlan = z.infer<typeof FolderPlanSchema>;

export const FOLDERS_STEP_ID = "folders";

const planOf = (ctx: StepContext): FolderPlan | undefined => {
  const r = FolderPlanSchema.safeParse(ctx.data());
  return r.success ? r.data : undefined;
};


const hasTable = (db: import("better-sqlite3").Database, t: string): boolean =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;

export function storeKnows(ai: AiRow, conv: string): boolean {
  return (
    withStoreRead(ai.storeFile, (db) => {
      const q = (t: string, col: string): boolean =>
        hasTable(db, t) &&
        db.prepare(`SELECT 1 FROM ${t} WHERE ${col} = ? COLLATE NOCASE LIMIT 1`).get(conv) !==
          undefined;
      return (
        q("conversations", "id") ||
        q("messages", "conversation_id") ||
        q("sessions", "conversation_id")
      );
    }) ?? false
  );
}

function downloadConversations(
  ai: AiRow,
  fileName: string,
  disk: { sha: string; size: number },
): { matched: string[]; nameOnly: boolean } {
  return (
    withStoreRead(ai.storeFile, (db) => {
      if (!hasTable(db, "messages")) return { matched: [], nameOnly: false };
      const rows = db.prepare("SELECT conversation_id, json FROM messages").all() as Array<{
        conversation_id: string;
        json: string;
      }>;
      const matched = new Set<string>();
      let nameOnly = false;
      for (const r of rows) {
        let m: {
          attachments?: Array<{
            file_id?: unknown;
            filename?: unknown;
            sha256?: unknown;
            size_bytes?: unknown;
          }>;
        };
        try {
          m = JSON.parse(r.json) as typeof m;
        } catch {
          throw new Error("a message in this AI's store cannot be read");
        }
        for (const a of m.attachments ?? []) {
          const id = typeof a.file_id === "string" ? a.file_id : undefined;
          const fn = typeof a.filename === "string" ? a.filename : undefined;
          const named =
            id === fileName ||
            (fn !== undefined && safeFilename(fn) === fileName) ||
            (id !== undefined && safeFilename(id) === fileName);
          if (!named) continue;
          const same =
            typeof a.sha256 === "string" &&
            a.sha256.toLowerCase() === disk.sha &&
            a.size_bytes === disk.size;
          if (same) matched.add(r.conversation_id);
          else nameOnly = true;
        }
      }
      return { matched: [...matched], nameOnly };
    }) ?? { matched: [], nameOnly: false }
  );
}

interface MemberInfo {
  id: string;
  type: string;
  owner?: string | null;
}

function ownerOf(ai: AiRow, members: readonly MemberInfo[]): string | undefined {
  const fromCfg = ai.agent.owner?.actor_id;
  if (fromCfg) return fromCfg.toLowerCase();
  const kv = withStoreRead(ai.storeFile, (db) => kvOf(db, "bind.owner_id"));
  if (kv) return kv.toLowerCase();
  const me = members.find((m) => m.id === ai.agent.actor_id.toLowerCase());
  return me?.owner ? me.owner.toLowerCase() : undefined;
}

type Members = { kind: "known"; members: MemberInfo[] } | { kind: "unknown"; why: string };

function localMembers(ai: AiRow, conv: string): MemberInfo[] | "group" | undefined {
  return withStoreRead(ai.storeFile, (db) => {
    if (!hasTable(db, "conversations")) return undefined;
    const r = db.prepare("SELECT json FROM conversations WHERE id = ? COLLATE NOCASE").get(conv) as
      { json: string } | undefined;
    if (!r) return undefined;
    let c: { type?: unknown; peer?: unknown; member_count?: unknown };
    try {
      c = JSON.parse(r.json) as typeof c;
    } catch {
      throw new Error("a conversation in this AI's store cannot be read");
    }
    if (c.type === "group") return "group";
    if (c.type !== "dm" || c.member_count !== 2) return undefined;
    const peer = ActorRefSchema.safeParse(c.peer);
    if (!peer.success) return undefined;
    return [
      { id: ai.agent.actor_id.toLowerCase(), type: "agent" },
      {
        id: peer.data.id.toLowerCase(),
        type: String(peer.data.type),
        owner: peer.data.owner_actor_id ?? null,
      },
    ];
  });
}

const DetailSchema = z
  .object({
    conversation: z.object({ type: z.string() }).loose(),
    members: z.array(MemberSchema.pick({ actor: true }).loose()),
  })
  .loose();

export const GROUP_NOT_IN_PLACE =
  "it is a group: the server names only its current members, so an AI that was removed cannot be ruled out";

async function membersOf(ctx: StepContext, d: StepDeps, ai: AiRow, conv: string): Promise<Members> {
  const local = localMembers(ai, conv);
  if (local === "group") return { kind: "unknown", why: GROUP_NOT_IN_PLACE };
  if (local) return { kind: "known", members: local };
  let api: ReturnType<typeof apiFor>;
  try {
    api = apiFor(ctx.home, ai, d, ctx.env);
  } catch (e) {
    return { kind: "unknown", why: (e as Error).message };
  }
  try {
    const r = await api.request("GET", `/v1/conversations/${encodeURIComponent(conv)}`);
    const p = DetailSchema.safeParse(r.data);
    if (!p.success)
      return { kind: "unknown", why: "the server's answer about the members cannot be read" };
    if (p.data.conversation.type !== "dm") return { kind: "unknown", why: GROUP_NOT_IN_PLACE };
    const ids = new Set(p.data.members.map((m) => m.actor.id.toLowerCase()));
    if (p.data.members.length !== 2 || ids.size !== 2 || !ids.has(ai.agent.actor_id.toLowerCase()))
      return {
        kind: "unknown",
        why: "the server does not name exactly this AI and one other member of this direct conversation",
      };
    return {
      kind: "known",
      members: p.data.members.map((m) => ({
        id: m.actor.id.toLowerCase(),
        type: String(m.actor.type),
        owner: m.actor.owner_actor_id ?? null,
      })),
    };
  } catch (e) {
    return {
      kind: "unknown",
      why: e instanceof ApiError ? `the server said ${e.code}` : "the server could not be reached",
    };
  }
}

function membersProblem(ai: AiRow, ms: readonly MemberInfo[]): string | undefined {
  const me = ai.agent.actor_id.toLowerCase();
  if (!ms.some((m) => m.id === me)) return "the AI is not among the conversation's members";
  const owner = ownerOf(ai, ms);
  for (const m of ms) {
    if (m.id === me || m.type === "human") continue;
    if (owner === undefined || !m.owner || m.owner.toLowerCase() === owner)
      return "another AI of the same owner is in the conversation";
  }
  return undefined;
}


interface Entry {
  rel: string;
  type: "dir" | "file" | "link";
  size?: number;
  sha?: string;
  link?: string;
  mode: number;
}

function manifest(root: string): Entry[] {
  const out: Entry[] = [];
  const walk = (rel: string): void => {
    const p = rel ? path.join(root, rel) : root;
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) {
      out.push({ rel, type: "link", link: fs.readlinkSync(p), mode: 0 });
      return;
    }
    if (st.isDirectory()) {
      out.push({ rel, type: "dir", mode: st.mode & 0o777 });
      for (const n of fs.readdirSync(p).sort()) walk(rel ? path.join(rel, n) : n);
      return;
    }
    if (!st.isFile()) throw new Error(`${p} is not a file or folder Baoboo can copy`);
    const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const h = crypto.createHash("sha256");
      const buf = Buffer.alloc(1 << 16);
      let n = 0;
      let size = 0;
      while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
        h.update(buf.subarray(0, n));
        size += n;
      }
      out.push({ rel, type: "file", size, sha: h.digest("hex"), mode: st.mode & 0o777 });
    } finally {
      fs.closeSync(fd);
    }
  };
  walk("");
  return out;
}

const sameManifest = (a: Entry[], b: Entry[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i]!;
    return (
      x.rel === y.rel &&
      x.type === y.type &&
      x.size === y.size &&
      x.sha === y.sha &&
      x.link === y.link
    );
  });

function fsyncPath(p: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, "r");
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function copyTree(src: string, dst: string): void {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) {
    fs.symlinkSync(fs.readlinkSync(src), dst);
    return;
  }
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { mode: 0o700 });
    for (const n of fs.readdirSync(src)) copyTree(path.join(src, n), path.join(dst, n));
    fs.chmodSync(dst, st.mode & 0o777);
    fsyncPath(dst);
    return;
  }
  if (!st.isFile()) throw new Error(`${src} is not a file or folder Baoboo can copy`);
  const rfd = fs.openSync(src, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const wfd = fs.openSync(
      dst,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      st.mode & 0o777,
    );
    try {
      const buf = Buffer.alloc(1 << 16);
      let n = 0;
      while ((n = fs.readSync(rfd, buf, 0, buf.length, null)) > 0) {
        writeAllSync(wfd, buf, 0, n);
      }
      fs.fsyncSync(wfd);
    } finally {
      fs.closeSync(wfd);
    }
  } finally {
    fs.closeSync(rfd);
  }
}

const partialsOf = (target: string): string[] => {
  const dir = path.dirname(target);
  const base = path.basename(target) + ".partial-";
  try {
    return fs
      .readdirSync(dir)
      .filter((n) => n.startsWith(base))
      .map((n) => path.join(dir, n));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
};

function removePartials(target: string): void {
  for (const p of partialsOf(target)) fs.rmSync(p, { recursive: true, force: true });
}

function checkedCopy(
  ctx: Pick<StepContext, "crash">,
  src: string,
  target: string,
  tag: string,
  afterCopy?: FolderDeps["afterCopy"],
): { dev: string; ino: string } {
  removePartials(target);
  const partial = `${target}.partial-${crypto.randomBytes(4).toString("hex")}`;
  const before = manifest(src);
  try {
    copyTree(src, partial);
  } catch (e) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw e;
  }
  ctx.crash(`copied-${tag}`);
  afterCopy?.(partial, src);
  const after = manifest(partial);
  if (!sameManifest(before, after) || !sameManifest(before, manifest(src))) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw new CopyMismatch(src);
  }
  fs.renameSync(partial, target);
  fsyncPath(path.dirname(target));
  ctx.crash(`renamed-${tag}`);
  const id = lstatIdent(target)!;
  return { dev: String(id.dev), ino: String(id.ino) };
}

class CopyMismatch extends Error {
  constructor(readonly src: string) {
    super(`the copy of ${src} does not match it (it changed while it was copied)`);
    this.name = "CopyMismatch";
  }
}

class Unreadable extends Error {
  constructor(
    readonly src: string,
    readonly code: string,
  ) {
    super(
      `${src} couldn't be read in full (no permission, or a disk problem), so it wasn't copied to the other drive (${code}).`,
    );
    this.name = "Unreadable";
  }
}

const readableWhole = (p: string): boolean => {
  try {
    manifest(p);
    return true;
  } catch {
    return false;
  }
};

const mkdirPlain = (dir: string): void => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
};


interface Ctx {
  root: string | undefined;
  q: string;
  ais: AiRow[];
}

function context(ctx: StepContext): Ctx {
  const cfg = new ConfigStore(ctx.home).load();
  const ais = aisOf(ctx.home);
  return { root: realRoot(workspacesDir(cfg)), q: quarantineDir(ctx.home), ais };
}

function topEntries(
  root: string,
): Array<{ name: string; dev: string; ino: string; st: fs.BigIntStats }> {
  const out: Array<{ name: string; dev: string; ino: string; st: fs.BigIntStats }> = [];
  for (const name of fs.readdirSync(root).sort()) {
    if (name.startsWith(".")) continue;
    const id = lstatIdent(path.join(root, name));
    if (!id) continue;
    if (isAiFolderName(name) && id.st.isDirectory()) continue;
    out.push({ name, dev: String(id.dev), ino: String(id.ino), st: id.st });
  }
  return out;
}

const legacyHomeDirs = (
  root: string,
  ais: AiRow[],
): Array<{ ai: AiRow; host: string; src: string; dst: string }> => {
  const out: Array<{ ai: AiRow; host: string; src: string; dst: string }> = [];
  const base = legacyCliHomesRoot(root);
  for (const ai of ais) {
    const own = aiWorkRoot(root, ai.agent.handle);
    const d = path.join(base, ai.agent.device_id);
    let names: string[];
    try {
      if (!fs.lstatSync(d).isDirectory()) continue;
      names = fs.readdirSync(d).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    if (own === undefined) continue;
    for (const h of names) {
      if (hostFolderName(h) === undefined) continue;
      const src = path.join(d, h);
      if (!fs.lstatSync(src).isDirectory()) continue;
      out.push({ ai, host: h, src, dst: path.join(own, CLI_HOMES_FOLDER, h) });
    }
  }
  return out;
};

function freeTarget(q: string, name: string, taken: Set<string>): string {
  const base = name.replace(/\//g, "_");
  for (let n = 0; ; n++) {
    const t = path.join(q, n === 0 ? base : `${base}-${n + 1}`);
    if (taken.has(t)) continue;
    let exists = true;
    try {
      fs.lstatSync(t);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      exists = false;
    }
    if (!exists && partialsOf(t).length === 0) {
      taken.add(t);
      return t;
    }
  }
}

function stillHolds(c: Ctx, it: FolderItem): boolean {
  const x = c.ais.find((a) => a.agent.actor_id.toLowerCase() === it.ai_actor_id);
  if (!x) return false;
  const knowers = c.ais.filter((a) => storeKnows(a, it.name));
  if (knowers.length !== 1 || knowers[0] !== x) return false;
  return !c.ais.some((a) => a !== x && (it.members ?? []).includes(a.agent.actor_id.toLowerCase()));
}

const isPresent = (p: string): boolean => lstatIdent(p) !== undefined;

function verifyPlan(ctx: StepContext): boolean {
  const c = context(ctx);
  const plan = planOf(ctx);
  if (c.root === undefined) {
    const homes = plan?.items.filter((i) => i.kind === "clihome") ?? [];
    return homes.every((i) => isPresent(i.target!));
  }
  if (!plan) return false;
  const owners = readOwnersAt(c.root);
  if (owners.kind !== "ok") return false;
  const attributed = plan.items.filter((i) => i.decision === "attribute");
  const want = attributed.map((i) => `${i.dev}:${i.ino}:${i.ai_actor_id}`).sort();
  const have = owners.record.entries
    .map((e) => `${entryKey(e)}:${e.ai_actor_id.toLowerCase()}`)
    .sort();
  if (JSON.stringify(want) !== JSON.stringify(have)) return false;
  const byKey = new Map(attributed.map((i) => [`${i.dev}:${i.ino}`, i]));
  const kept = new Map(
    plan.items.filter((i) => i.decision === "kept").map((i) => [`${i.dev}:${i.ino}`, i]),
  );
  for (const e of topEntries(c.root)) {
    const k = kept.get(`${e.dev}:${e.ino}`);
    if (k && k.name === e.name) {
      if (readableWhole(path.join(c.root, e.name))) return false;
      continue;
    }
    const it = byKey.get(`${e.dev}:${e.ino}`);
    if (!it || it.name !== e.name || !e.st.isDirectory() || !stillHolds(c, it)) return false;
  }
  for (const it of plan.items) {
    if (it.decision === "aside" || it.decision === "move") {
      if (!isPresent(it.target!) || partialsOf(it.target!).length) return false;
      const t = lstatIdent(it.target!)!;
      const want2 = it.target_ino ? `${it.target_dev}:${it.target_ino}` : `${it.dev}:${it.ino}`;
      if (identKey(t) !== want2) return false;
    }
    if (
      it.decision === "copy" &&
      !(!isPresent(it.target!) && !readableWhole(path.join(legacyCliHomesRoot(c.root), it.name))) &&
      (!isPresent(it.target!) ||
        partialsOf(it.target!).length ||
        !isPresent(migratedCliHomeMark(path.dirname(it.target!), path.basename(it.target!))))
    )
      return false;
  }
  for (const h of legacyHomeDirs(c.root, c.ais))
    if (!plan.items.some((i) => i.kind === "clihome" && i.target === h.dst) && !isPresent(h.dst))
      return false;
  return true;
}

export function foldersStep(d: StepDeps = {}, fd: FolderDeps = {}): MigrationStep {
  const rename = fd.rename ?? ((a: string, b: string) => fs.renameSync(a, b));

  const relocate = (ctx: StepContext, it: FolderItem, src: string, heldKnows: boolean): void => {
    const target = it.target!;
    const now = lstatIdent(src);
    const there = lstatIdent(target);
    const keep = (t: { dev: bigint; ino: bigint }): void => {
      if (`${t.dev}:${t.ino}` === `${it.dev}:${it.ino}`) return;
      it.target_dev = String(t.dev);
      it.target_ino = String(t.ino);
    };
    if (!now) {
      if (there) return keep(there);
      throw new Error(`${src} is gone and is not at ${target}`);
    }
    if (`${now.dev}:${now.ino}` !== `${it.dev}:${it.ino}`)
      throw new Error(
        `${src} changed since the plan was made; Baoboo plans it again at its next start`,
      );
    mkdirPlain(path.dirname(target));
    if (there) {
      if (!sameManifest(manifest(src), manifest(target)))
        throw new Error(`${src} and its copy at ${target} differ; both are kept`);
      keep(there);
      fs.rmSync(src, { recursive: true, force: true });
      ctx.crash(`removed-${it.name}`);
      return;
    }
    removePartials(target);
    try {
      rename(src, target);
      fsyncPath(path.dirname(target));
      fsyncPath(path.dirname(src));
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    }
    if (heldKnows)
      throw new Error(
        `${src} is in use by an AI that is online; Baoboo sets it aside at its next start`,
      );
    let id: { dev: string; ino: string };
    try {
      id = checkedCopy(ctx, src, target, it.name.replace(/\//g, "_"), fd.afterCopy);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code === "EACCES" || code === "EPERM") && !readableWhole(src))
        throw new Unreadable(src, code);
      throw e;
    }
    it.target_dev = id.dev;
    it.target_ino = id.ino;
    const again = lstatIdent(src);
    if (again && `${again.dev}:${again.ino}` === `${it.dev}:${it.ino}`) {
      fs.rmSync(src, { recursive: true, force: true });
      fsyncPath(path.dirname(src));
    }
    ctx.crash(`removed-${it.name.replace(/\//g, "_")}`);
  };

  return {
    id: FOLDERS_STEP_ID,
    thing: "your AIs' old conversation folders",
    needs: ["backup"],
    verify: (ctx) => verifyPlan(ctx),
    run: async (ctx) => {
      const c = context(ctx);
      const prior = planOf(ctx)?.items ?? [];
      const stillThere = (i: FolderItem): boolean => {
        if (c.root === undefined) return false;
        const now = lstatIdent(path.join(c.root, i.name));
        return now !== undefined && `${now.dev}:${now.ino}` === `${i.dev}:${i.ino}`;
      };
      const items: FolderItem[] = prior.filter(
        (i) =>
          i.decision !== "attribute" &&
          !(
            (i.decision === "aside" || i.decision === "move") &&
            !isPresent(i.target!) &&
            !stillThere(i)
          ),
      );
      for (const i of items) if (i.decision === "kept") i.decision = "aside";
      const taken = new Set(items.map((i) => i.target).filter((t): t is string => !!t));
      const held = new Set(ctx.heldAis);
      if (c.root !== undefined) {
        const prevAttr = new Map(
          prior.filter((i) => i.decision === "attribute").map((i) => [`${i.dev}:${i.ino}`, i]),
        );
        for (const e of topEntries(c.root)) {
          const key = `${e.dev}:${e.ino}`;
          if (
            items.some(
              (i) =>
                `${i.dev}:${i.ino}` === key && (i.decision === "aside" || i.decision === "move"),
            )
          )
            continue;
          const was = prevAttr.get(key);
          if (was && was.name === e.name && e.st.isDirectory() && stillHolds(c, was)) {
            items.push(was);
            continue;
          }
          const aside = (kind: FolderItem["kind"], reason: string): void => {
            items.push({
              name: e.name,
              kind,
              dev: e.dev,
              ino: e.ino,
              decision: "aside",
              target: freeTarget(c.q, e.name, taken),
              reason,
            });
          };
          if (e.name.toLowerCase() === DOWNLOADS_FOLDER && e.st.isDirectory()) {
            for (const f of fs.readdirSync(path.join(c.root, e.name)).sort()) {
              const fp = path.join(c.root, e.name, f);
              const fid = lstatIdent(fp);
              if (!fid || !fid.st.isFile() || fid.st.nlink !== 1n || f.startsWith(".")) continue;
              let disk: Entry;
              try {
                disk = manifest(fp)[0]!;
              } catch {
                continue;
              }
              if (disk.type !== "file") continue;
              fd.afterHash?.(fp);
              const seen = c.ais.map((a) => ({
                a,
                ...downloadConversations(a, f, { sha: disk.sha!, size: disk.size! }),
              }));
              const users = seen
                .filter((x) => x.matched.length > 0)
                .map((x) => ({ a: x.a, convs: x.matched }));
              if (users.length !== 1) continue;
              const x = users[0]!;
              if (seen.some((y) => y.a !== x.a && y.nameOnly)) continue;
              const again = lstatIdent(fp);
              if (
                !again ||
                identKey(again) !== identKey(fid) ||
                again.st.size !== BigInt(disk.size!)
              )
                continue;
              let ok = true;
              for (const conv of x.convs) {
                const m = await membersOf(ctx, d, x.a, conv);
                if (m.kind !== "known" || membersProblem(x.a, m.members) !== undefined) ok = false;
              }
              const own = aiWorkRoot(c.root, x.a.agent.handle);
              if (!ok || own === undefined) continue;
              const target = path.join(own, DOWNLOADS_FOLDER, f);
              if (isPresent(target) || taken.has(target)) continue;
              taken.add(target);
              items.push({
                name: `${e.name}/${f}`,
                kind: "download",
                dev: String(fid.dev),
                ino: String(fid.ino),
                decision: "move",
                ai_device_id: x.a.agent.device_id,
                ai_actor_id: x.a.agent.actor_id.toLowerCase(),
                target,
                sha: disk.sha!,
                size: disk.size!,
              });
            }
            aside("downloads", "the downloads folder was shared by every AI");
            continue;
          }
          if (conversationFolderName(e.name) === undefined || !e.st.isDirectory()) {
            aside("other", "not a conversation folder");
            continue;
          }
          const knowers = c.ais.filter((a) => storeKnows(a, e.name));
          if (knowers.length !== 1) {
            aside(
              "conv",
              knowers.length
                ? "several of your AIs know this conversation"
                : "none of your AIs here knows this conversation",
            );
            continue;
          }
          const x = knowers[0]!;
          const m = await membersOf(ctx, d, x, e.name);
          if (m.kind !== "known") {
            aside("conv", `its members are not known (${m.why})`);
            continue;
          }
          const why = membersProblem(x, m.members);
          if (why) {
            aside("conv", why);
            continue;
          }
          items.push({
            name: e.name,
            kind: "conv",
            dev: e.dev,
            ino: e.ino,
            decision: "attribute",
            ai_device_id: x.agent.device_id,
            ai_actor_id: x.agent.actor_id.toLowerCase(),
            members: m.members.map((y) => y.id).sort(),
          });
        }
        for (const h of legacyHomeDirs(c.root, c.ais)) {
          if (items.some((i) => i.kind === "clihome" && i.target === h.dst)) continue;
          if (isPresent(h.dst)) continue;
          const id = lstatIdent(h.src)!;
          items.push({
            name: path.join(h.ai.agent.device_id, h.host),
            kind: "clihome",
            dev: String(id.dev),
            ino: String(id.ino),
            decision: "copy",
            ai_device_id: h.ai.agent.device_id,
            ai_actor_id: h.ai.agent.actor_id.toLowerCase(),
            target: h.dst,
          });
        }
      }
      const plan: FolderPlan = { v: 1, items, told: planOf(ctx)?.told ?? [] };
      ctx.saveData(plan);
      ctx.crash("planned");
      if (c.root === undefined) return;
      const entries: OwnerEntry[] = items
        .filter((i) => i.decision === "attribute")
        .map((i) => ({
          name: i.name,
          dev: i.dev,
          ino: i.ino,
          ai_device_id: i.ai_device_id!,
          ai_actor_id: i.ai_actor_id!,
        }));
      writeOwners(c.root, { v: 1, entries }, ctx.env);
      ctx.crash("owners");
      const save = (): void => ctx.saveData(plan);
      const knownByHeld = (name: string): boolean =>
        c.ais.some((a) => held.has(a.agent.device_id) && storeKnows(a, name));
      for (const it of items.filter((i) => i.decision === "move")) {
        const src = path.join(c.root, it.name);
        const own = path.dirname(path.dirname(it.target!));
        if (!isPresent(src) && isPresent(it.target!)) continue;
        let now: Entry | undefined;
        try {
          now = manifest(src)[0];
        } catch {
          now = undefined;
        }
        if (!now || now.type !== "file" || now.sha !== it.sha || now.size !== it.size) {
          items.splice(items.indexOf(it), 1);
          save();
          continue;
        }
        mkdirPlain(own);
        mkdirPlain(path.dirname(it.target!));
        relocate(ctx, it, src, false);
        save();
        ctx.crash(`moved-${it.name.replace(/\//g, "_")}`);
      }
      const asides = items
        .filter((i) => i.decision === "aside")
        .sort((a, b) => Number(a.kind === "downloads") - Number(b.kind === "downloads"));
      for (const it of asides) {
        const src = path.join(c.root, it.name);
        const id = lstatIdent(src);
        if (id && `${id.dev}:${id.ino}` !== `${it.dev}:${it.ino}` && isPresent(it.target!))
          continue;
        try {
          relocate(ctx, it, src, knownByHeld(it.name));
        } catch (e) {
          if (!(e instanceof Unreadable)) throw e;
          it.decision = "kept";
          it.reason = e.message.slice(0, 300);
          if (!it.kept_told) {
            ctx.review(
              "folder_kept_unreadable",
              `Some files in the old folder ${it.name} could not be read, so Baoboo could not move it to ${c.q} on the other drive. It stays in ${c.root}, and no AI can use it. Make its files readable (or move it yourself); Baoboo sets it aside at its next start after that.`,
            );
            it.kept_told = true;
          }
        }
        save();
        ctx.crash(`aside-${it.name}`);
      }
      const mark = (it: FolderItem): void => {
        const m = migratedCliHomeMark(path.dirname(it.target!), path.basename(it.target!));
        if (isPresent(m)) return;
        fs.writeFileSync(m, "copied from the 0.2.x CliHomes and checked by the update\n", {
          mode: 0o600,
          flag: "wx",
        });
        fsyncPath(path.dirname(m));
      };
      for (const it of items.filter((i) => i.decision === "copy")) {
        if (isPresent(it.target!)) {
          removePartials(it.target!);
          mark(it);
          continue;
        }
        const src = path.join(legacyCliHomesRoot(c.root), it.name);
        if (!isPresent(src)) {
          items.splice(items.indexOf(it), 1);
          save();
          continue;
        }
        mkdirPlain(path.dirname(it.target!));
        let id: { dev: string; ino: string };
        try {
          id = checkedCopy(ctx, src, it.target!, it.name.replace(/\//g, "_"), fd.afterCopy);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if ((code !== "EACCES" && code !== "EPERM") || readableWhole(src)) throw e;
          if (!it.kept_told) {
            ctx.review(
              "cli_home_unreadable",
              `Some files in ${src} could not be read, so Baoboo did not copy this sign-in folder into ${it.target}. The old one stays in use. Make its files readable; Baoboo copies it at its next start after that.`,
            );
            it.kept_told = true;
            save();
          }
          continue;
        }
        it.target_dev = id.dev;
        it.target_ino = id.ino;
        mark(it);
        save();
      }
      const untold = asides.filter((i) => !i.told && i.decision === "aside");
      if (untold.length) {
        const names = untold.map((i) => i.name).join(", ");
        ctx.review(
          "folders_set_aside",
          `Baoboo set aside old conversation folders it could not match to exactly one of your AIs: ${names}. They are kept in ${c.q}. To give one to an AI, run this on this computer:\n  baoboo migrate --assign <folder> <Baoboo ID>`,
        );
        for (const i of untold) i.told = true;
        save();
      }
      for (const ai of c.ais)
        for (const fr of ai.agent.file_roots) {
          const p = path.resolve(expandHome(fr, userHomeOf(ctx, d)));
          const rel = path.relative(c.root, p);
          if (!rel || escapesUp(rel) || path.isAbsolute(rel)) continue;
          const top = rel.split(path.sep)[0]!;
          if (top === ai.agent.handle) continue;
          const tag = `file_root:${ai.agent.device_id}:${p}`;
          if (plan.told!.includes(tag)) continue;
          plan.told!.push(tag);
          save();
          ctx.review(
            "file_root_old_folder",
            `${aiLabel(ai.agent)}'s settings give it a folder inside the shared work folder (${p}). AIs can't use that spot any more. To fix it, move what it needs into its own folder, then run:\n  baoboo migrate --assign <folder> ${aiLabel(ai.agent).replace(/ /g, "")}\nOr remove that folder from file_roots in its config.yaml.`,
          );
        }
    },
  };
}


export type AssignResult =
  { ok: true; target: string; ai: string } | { ok: false; message: string };

export function assignFolder(o: {
  home: string;
  folder: string;
  ai: string;
  env?: NodeJS.ProcessEnv;
  rename?: (from: string, to: string) => void;
  afterCopy?: FolderDeps["afterCopy"];
}): AssignResult {
  const fail = (message: string): AssignResult => ({ ok: false, message });
  const release = acquireLock(runnerLockPath(o.home), "migrate");
  if (!release) {
    const h = readLock(runnerLockPath(o.home));
    return fail(
      `Baoboo is running on this computer (${holderLabel(h?.role, h?.pid)}). Stop it first, then run this again. To stop it, run:\n  baoboo run --stop`,
    );
  }
  try {
    const cfg = new ConfigStore(o.home).load();
    let agent;
    try {
      agent = selectAgent(cfg, o.ai);
    } catch (error) {
      if (error instanceof AmbiguousPublicAiError) throw error;
      return fail(
        `No AI with the Baoboo ID ${o.ai} is connected on this computer. To see the ones that are, run:\n  baoboo ai list`,
      );
    }
    const q = quarantineDir(o.home);
    const qId = lstatIdent(q);
    if (!qId || !qId.st.isDirectory()) return fail("Nothing was set aside on this computer.");
    const name = path.basename(o.folder.replace(/\/+$/, ""));
    const src = path.isAbsolute(o.folder) ? path.resolve(o.folder) : path.join(q, name);
    const parent = lstatIdent(path.dirname(src));
    if (!parent || identKey(parent) !== identKey(qId))
      return fail(`${o.folder} is not one of the folders Baoboo set aside (they are in ${q}).`);
    const it0 = lstatIdent(src);
    if (!it0)
      return fail(`${o.folder} is not one of the folders Baoboo set aside (they are in ${q}).`);
    if (it0.st.isSymbolicLink() || (!it0.st.isDirectory() && !it0.st.isFile()))
      return fail(`${name} is not a plain folder or file; Baoboo does not move it.`);
    if (name.includes(".partial-"))
      return fail(`${name} is an unfinished copy, not a folder Baoboo set aside.`);
    if (conversationFolderName(name) === undefined)
      return fail(
        `${name} cannot be a folder in an AI's own area; move it yourself if you want to keep it.`,
      );
    const root = realRoot(workspacesDir(cfg));
    if (root === undefined) return fail("The AIs' work folder is not there.");
    const own = aiWorkRoot(root, agent.handle);
    if (own === undefined)
      return fail(
        `${o.ai} has no work folder on this computer yet. To make one, start Baoboo once:\n  baoboo run\nThen run this again.`,
      );
    const target = path.join(own, name);
    if (isPresent(target))
      return fail(`${aiLabel(agent)} already has a folder called ${name}, so nothing was moved.`);
    const j = readJournal(o.home);
    if (j.kind === "damaged")
      return fail(
        "Baoboo's update record on this computer is damaged. To see what is wrong, run this in a terminal:\n  baoboo migrate --check",
      );
    mkdirPlain(own);
    removePartials(target);
    const rename = o.rename ?? ((a: string, b: string) => fs.renameSync(a, b));
    try {
      rename(src, target);
      fsyncPath(own);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
      try {
        checkedCopy(
          { crash: (n) => crashPoint(`assign:${n}`, o.env) },
          src,
          target,
          "assign",
          o.afterCopy,
        );
      } catch (e2) {
        const why = (e2 as Error).message;
        const advice = e2 instanceof CopyMismatch ? "Close what may be writing there" : "Fix that";
        return fail(
          `Nothing was moved: ${why}. ${advice}, then run this again:\n  baoboo migrate --assign ${o.folder} ${o.ai}`,
        );
      }
      const again = lstatIdent(src);
      if (again && identKey(again) === identKey(it0))
        fs.rmSync(src, { recursive: true, force: true });
    }
    try {
      fs.chmodSync(target, 0o700);
    } catch {
    }
    if (j.kind === "ok") {
      const step = j.record.steps[FOLDERS_STEP_ID];
      const plan = FolderPlanSchema.safeParse(step?.data);
      if (step && plan.success) {
        for (const it of plan.data.items)
          if (it.target === src && it.decision === "aside")
            Object.assign(it, {
              decision: "assigned" as const,
              ai_device_id: agent.device_id,
              ai_actor_id: agent.actor_id.toLowerCase(),
              target,
            });
        step.data = plan.data;
        writeJournal(o.home, j.record, o.env);
      }
    }
    return { ok: true, target, ai: aiLabel(agent) };
  } finally {
    release();
  }
}
