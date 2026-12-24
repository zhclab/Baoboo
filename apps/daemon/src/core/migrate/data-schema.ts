// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import Database from "better-sqlite3";
import YAML from "yaml";
import { z } from "zod";
import { formatBaobooId } from "@baoboo/protocol";
import { serviceFileOf } from "../../commands/service.js";
import { homeOfEnv, hostContext } from "../host-paths.js";
import { acquireLock, holdersIn } from "../lock.js";
import { versionInfo } from "../../version.js";
import {
  SCHEMA_PLAN,
  crashPoint,
  dataVersionOfRelease,
  dataVersionPath,
  forwardPath,
  readDataVersion,
  releaseOfDataVersion,
  restorePlanPath,
  writeJsonAtomic,
  type DataVersionRead,
  type SchemaPlan,
} from "./data-version.js";
import { GATE_EXIT, GATE_SENTENCES, GateRefusal, newerSentence } from "./gate.js";
import { MIGRATION_DIR, readJournal } from "./journal.js";

export { FORWARD_MIGRATIONS, forwardPath } from "./data-version.js";

const MANIFEST = "manifest.json";
const SPACE_MARGIN = 20 * 1024 * 1024;
export const SCHEMA_BACKUP_KEEP_MS = 30 * 24 * 3600_000;

export const schemaBackupDir = (home: string, version: number): string =>
  path.join(home, MIGRATION_DIR, `schema-${version}`);
const stagingDir = (home: string): string => path.join(home, MIGRATION_DIR, "restore-staging");

const ManifestSchema = z.strictObject({
  v: z.literal(1),
  id: z.string().min(1).max(64),
  schema_version: z.int().min(1),
  made_by: z.string().max(64),
  at: z.string().max(64),
  files: z.record(
    z.string().max(200),
    z.strictObject({
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      mode: z.int().min(0).max(0o777),
    }),
  ),
});
type Manifest = z.infer<typeof ManifestSchema>;

const RESTORABLE = [
  /^config\.yaml$/,
  /^data-version\.json$/,
  /^agents\/[0-9A-Za-z-]{1,64}\/store\.db$/,
  /^service\/(?:baoboo\.service|com\.heybaoboo\.baoboo-daemon\.plist)$/,
];

export interface SchemaDeps {
  platform?: NodeJS.Platform;
  userHome?: string;
  version?: string;
  now?: () => Date;
  freeBytes?: (dir: string) => number | undefined;
  copyFile?: (from: string, to: string) => void;
  uid?: number;
  schemaPlan?: SchemaPlan;
}

const sha256 = (b: Buffer | string): string => crypto.createHash("sha256").update(b).digest("hex");
const hashOf = (file: string): string => sha256(fs.readFileSync(file));
const userHomeOf = (env: NodeJS.ProcessEnv, d: SchemaDeps): string =>
  d.userHome ?? homeOfEnv(env) ?? hostContext().home;
const serviceFile = (env: NodeJS.ProcessEnv, d: SchemaDeps): string | undefined =>
  serviceFileOf(
    { platform: d.platform ?? process.platform, userHome: userHomeOf(env, d), env },
    env,
  );

function fsyncPath(p: string): void {
  const fd = fs.openSync(p, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

const lstatOf = (p: string): fs.Stats | undefined => {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
};

function agentFolders(home: string): string[] {
  try {
    return fs
      .readdirSync(path.join(home, "agents"), { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

function freeBytesAt(dir: string): number | undefined {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

export const NO_SPACE_SENTENCE = (needMb: number): string =>
  `There is not enough free disk space to back up Baoboo's data before the update (about ${needMb} MB needed). Nothing was changed. Free some space; Baoboo tries again at its next start.`;
const NO_BACKUP_SENTENCE = (why: string): string =>
  `Baoboo could not back up its data before the update, so the update did not start. Nothing was changed. Baoboo tries again at its next start; to try now, run:\n  baoboo migrate\nDetails: ${why}`;


export async function backupBeforeMigration(o: {
  home: string;
  env?: NodeJS.ProcessEnv;
  deps?: SchemaDeps;
  version?: number;
}): Promise<string> {
  const env = o.env ?? process.env;
  const d = o.deps ?? {};
  const version = o.version ?? 1;
  const root = path.join(o.home, MIGRATION_DIR);
  const final = schemaBackupDir(o.home, version);
  const next = `${final}.next`;
  const old = `${final}.old`;
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.rmSync(next, { recursive: true, force: true });
    const sources = backupSources(o.home, env, d, version);
    const need = sources.reduce((n, s) => n + fs.statSync(s.file).size, 0) + SPACE_MARGIN;
    const free = (d.freeBytes ?? freeBytesAt)(root);
    if (free !== undefined && free < need)
      throw new GateRefusal("no_backup", NO_SPACE_SENTENCE(Math.ceil(need / 1048576)));
    fs.mkdirSync(next, { mode: 0o700 });
    const files: Manifest["files"] = {};
    for (const s of sources) {
      const target = path.join(next, s.rel);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      if (s.db) await copyStore(s.file, target);
      else {
        (d.copyFile ?? ((a, b) => fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL)))(
          s.file,
          target,
        );
        if (hashOf(target) !== hashOf(s.file)) throw new Error(`${s.rel} changed while copied`);
      }
      fs.chmodSync(target, 0o600);
      fsyncPath(target);
      files[s.rel] = { sha256: hashOf(target), mode: fs.statSync(s.file).mode & 0o777 };
      crashPoint("schema-backup:copied", env);
    }
    const manifest: Manifest = {
      v: 1,
      id: crypto.randomUUID(),
      schema_version: version,
      made_by: d.version ?? versionInfo().version,
      at: (d.now ?? (() => new Date()))().toISOString(),
      files,
    };
    writeJsonAtomic(path.join(next, MANIFEST), manifest);
    crashPoint("schema-backup:manifest", env);
    fs.rmSync(old, { recursive: true, force: true });
    if (lstatOf(final)) fs.renameSync(final, old);
    crashPoint("schema-backup:moved-old", env);
    fs.renameSync(next, final);
    fsyncPath(root);
    crashPoint("schema-backup:sealed", env);
    fs.rmSync(old, { recursive: true, force: true });
    return manifest.id;
  } catch (e) {
    fs.rmSync(next, { recursive: true, force: true });
    if (e instanceof GateRefusal) throw e;
    throw new GateRefusal("no_backup", NO_BACKUP_SENTENCE((e as Error).message.slice(0, 300)));
  }
}

function backupSources(
  home: string,
  env: NodeJS.ProcessEnv,
  d: SchemaDeps,
  version: number,
): Array<{ rel: string; file: string; db?: boolean }> {
  const out: Array<{ rel: string; file: string; db?: boolean }> = [];
  const plain = (rel: string, file: string, db?: boolean): void => {
    const st = lstatOf(file);
    if (!st) return;
    if (!st.isFile())
      throw new Error(
        `${rel} is a link or a folder, not a plain file. Put the real file in its place; Baoboo then tries again`,
      );
    out.push({ rel, file, ...(db ? { db } : {}) });
  };
  plain("config.yaml", path.join(home, "config.yaml"));
  if (version > 1) plain("data-version.json", dataVersionPath(home));
  for (const device of agentFolders(home))
    plain(`agents/${device}/store.db`, path.join(home, "agents", device, "store.db"), true);
  const svc = serviceFile(env, d);
  if (svc && !lstatOf(svc)?.isSymbolicLink()) plain(`service/${path.basename(svc)}`, svc);
  return out;
}

async function copyStore(from: string, to: string): Promise<void> {
  const db = new Database(from, { readonly: true, fileMustExist: true });
  try {
    await db.backup(to);
  } finally {
    db.close();
  }
  const copy = new Database(to, { fileMustExist: true });
  try {
    const r = copy.pragma("integrity_check", { simple: true });
    if (r !== "ok") throw new Error(`the copy of ${path.basename(from)} does not pass its check`);
    copy.pragma("journal_mode = DELETE");
  } finally {
    copy.close();
  }
  for (const side of ["-wal", "-shm"]) fs.rmSync(`${to}${side}`, { force: true });
}


class Refused extends Error {}

const unusable = (version: number, why: string): Refused =>
  new Refused(
    `This backup can't be used: ${why}. Keep using this Baoboo as it is. Nothing was changed.`,
  );

function assertPrivate(p: string, st: fs.Stats, version: number, uid: number | undefined): void {
  const name = path.basename(p);
  if (st.isSymbolicLink())
    throw unusable(version, `${name} is a link (a shortcut), not the real folder`);
  if (uid !== undefined && st.uid !== uid)
    throw unusable(version, `${name} belongs to another user`);
  if (st.mode & 0o077) throw unusable(version, `${name} can be read by other users`);
}

function readBackup(home: string, version: number, d: SchemaDeps): Manifest {
  const dir = schemaBackupDir(home, version);
  const uid = d.uid ?? process.getuid?.();
  const top = lstatOf(dir);
  if (!top)
    throw new Refused(
      "There is no backup on this computer for going back to that release. Nothing was changed; keep using this Baoboo as it is.",
    );
  assertPrivate(dir, top, version, uid);
  if (!top.isDirectory()) throw unusable(version, "it is not a folder");

  const found = new Set<string>();
  const walk = (rel: string): void => {
    for (const name of fs.readdirSync(path.join(dir, rel))) {
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(path.join(dir, r));
      assertPrivate(path.join(dir, r), st, version, uid);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) found.add(r);
      else throw unusable(version, `${name} is not a file`);
    }
  };
  walk("");
  if (!found.delete(MANIFEST)) throw unusable(version, "its list of files is missing");

  let manifest: Manifest;
  try {
    manifest = ManifestSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), "utf8")));
  } catch {
    throw unusable(version, "its list of files is damaged");
  }
  if (manifest.schema_version !== version)
    throw unusable(version, "it was made for another data version");
  const named = Object.keys(manifest.files);
  for (const rel of named)
    if (!RESTORABLE.some((re) => re.test(rel)))
      throw unusable(version, `it lists a file a backup should not hold (${rel})`);
  if (named.length !== found.size || named.some((rel) => !found.has(rel)))
    throw unusable(version, "its files are not the ones it lists");
  for (const rel of named)
    if (hashOf(path.join(dir, rel)) !== manifest.files[rel]!.sha256)
      throw unusable(version, `${rel} is damaged`);
  if (!manifest.files["config.yaml"]) throw unusable(version, "it holds no settings");
  return manifest;
}


type Row = Record<string, unknown>;

function rowsOf(text: string, what: string): Row[] {
  const doc = YAML.parse(text) as { agents?: unknown } | null;
  if (doc === null || typeof doc !== "object" || !Array.isArray(doc.agents ?? []))
    throw new Refused(
      `${what} cannot be read, so Baoboo cannot tell who may use your AIs. Nothing was changed. ${
        what === "Your settings file"
          ? "To see what is wrong, run:\n  baoboo doctor"
          : "Keep using this Baoboo as it is."
      }`,
    );
  return (doc.agents ?? []) as Row[];
}

const CANNOT_TELL =
  "Your settings file cannot be read, so Baoboo cannot tell who may use your AIs. Nothing was changed. To see what is wrong, run:\n  baoboo doctor";

function readLive(home: string): { doc: Row; rows: Row[] } {
  try {
    const text = fs.readFileSync(path.join(home, "config.yaml"), "utf8");
    const rows = rowsOf(text, "Your settings file");
    return { doc: YAML.parse(text) as Row, rows };
  } catch (e) {
    if (e instanceof Refused) throw e;
    throw new Refused(CANNOT_TELL);
  }
}

const releaseWords = (v: number): string => {
  const rel = releaseOfDataVersion(v);
  return rel ? `what Baoboo ${rel} reads` : "an earlier form";
};
function whenWords(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}
const labelOf = (r: Row): string => String(r.handle ?? r.actor_id ?? r.device_id ?? "an AI");
const sameAi = (a: Row, b: Row): boolean =>
  a.device_id === b.device_id && a.actor_id === b.actor_id;

function settingsForRestore(
  backupText: string,
  live: { doc: Row; rows: Row[] },
  version: number,
  plan: SchemaPlan,
): { text: string; keep: Row[]; gone: string[]; away: string[] } {
  const hops = forwardPath(version, plan.current, plan.forward);
  const dropRow = hops.flatMap((h) => h.rowFieldsAdded ?? []);
  const dropTop = hops.flatMap((h) => h.topFieldsAdded ?? []);
  const keep: Row[] = [];
  const gone: string[] = [];
  const away: string[] = [];
  const agents: Row[] = [];
  for (const row of rowsOf(backupText, "The backup's settings")) {
    const now = live.rows.find((l) => sameAi(l, row));
    if (!now || now.desired === "stopped" || now.desired === "away") {
      (now?.desired === "away" ? away : gone).push(labelOf(row));
      continue;
    }
    keep.push(row);
    agents.push(Object.fromEntries(Object.entries(now).filter(([k]) => !dropRow.includes(k))));
  }
  const doc: Row = {
    ...Object.fromEntries(Object.entries(live.doc).filter(([k]) => !dropTop.includes(k))),
    agents,
  };
  const same = isDeepStrictEqual(doc, YAML.parse(backupText));
  return { text: same ? backupText : YAML.stringify(doc), keep, gone, away };
}

const kvRows = (db: Database.Database): Array<{ key: string; value: string }> => {
  const has = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'")
    .get();
  return has
    ? (db.prepare("SELECT key, value FROM kv WHERE key LIKE 'bind.%'").all() as Array<{
        key: string;
        value: string;
      }>)
    : [];
};

const liveSession = (raw: string | undefined): Row | undefined => {
  if (raw === undefined) return undefined;
  const v = JSON.parse(raw) as Row | null;
  return v && v.confirmed === true && !v.stopped ? v : undefined;
};

const hasTable = (db: Database.Database | undefined, name: string): boolean =>
  !!db?.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const columnsOf = (db: Database.Database, table: string): string[] =>
  (
    db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as Array<{ name: string }>
  ).map((c) => c.name);

const liveRows = (live: Database.Database | undefined, table: string): Row[] =>
  live && hasTable(live, table) ? (live.prepare(`SELECT * FROM ${table}`).all() as Row[]) : [];

function settleWaitingWork(db: Database.Database, live: Database.Database | undefined): void {
  for (const [table, fields] of [
    [
      "bind_held",
      ["state", "request_id", "text", "file_path", "detail", "mentions", "content_sha"],
    ],
    ["bind_relay", ["state", "error", "text"]],
  ] as const) {
    if (!hasTable(db, table)) continue;
    const have = columnsOf(db, table).filter((c) => (fields as readonly string[]).includes(c));
    const today = new Map(liveRows(live, table).map((r) => [r.id, r]));
    for (const { id } of db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>) {
      const now = today.get(id);
      if (!now) db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      else {
        const set = have.filter((f) => f in now);
        db.prepare(`UPDATE ${table} SET ${set.map((f) => `${f} = ?`).join(", ")} WHERE id = ?`).run(
          ...set.map((f) => now[f] as string | null),
          id,
        );
      }
    }
  }
  for (const table of ["bind_delivery", "bind_nonce"]) {
    if (!hasTable(db, table) && hasTable(live, table)) {
      const made = live!
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as { sql: string };
      db.exec(made.sql);
    }
    if (!hasTable(db, table)) continue;
    const shared = columnsOf(db, table);
    const put = db.prepare(
      `INSERT OR REPLACE INTO ${table} (${shared.join(", ")}) VALUES (${shared.map(() => "?").join(", ")})`,
    );
    for (const row of liveRows(live, table))
      put.run(...shared.map((c) => (row[c] ?? null) as string | number | null));
  }
  if (hasTable(db, "bind_delivery")) {
    const closes = columnsOf(db, "bind_delivery").includes("fence_closed")
      ? ", fence_closed = 1"
      : "";
    db.exec(`UPDATE bind_delivery SET state = 'done'${closes}`);
  }
}

function applyLiveAccess(stagedStore: string, liveStore: string): void {
  const live = lstatOf(liveStore)
    ? new Database(liveStore, { readonly: true, fileMustExist: true })
    : undefined;
  const db = new Database(stagedStore, { fileMustExist: true });
  try {
    db.pragma("secure_delete = ON");
    live?.pragma("busy_timeout = 5000");
    const today = live ? kvRows(live) : [];
    const before = kvRows(db);
    const session = (rows: typeof today): string | undefined =>
      rows.find((r) => r.key === "bind.binding")?.value;
    const was = liveSession(session(before));
    const now = liveSession(session(today));
    const same =
      was !== undefined &&
      now !== undefined &&
      was.host === now.host &&
      was.nativeSessionId === now.nativeSessionId &&
      was.workdir === now.workdir;
    const carried = today.filter(
      (r) => !["bind.binding", "bind.pending", "bind.waiting"].includes(r.key),
    );
    db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const put = db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)");
    db.transaction(() => {
      db.prepare("DELETE FROM kv WHERE key LIKE 'bind.%'").run();
      for (const r of carried) put.run(r.key, r.value);
      if (same) put.run("bind.binding", session(today)!);
      settleWaitingWork(db, live);
    })();
    db.pragma("journal_mode = DELETE");
  } finally {
    db.close();
    live?.close();
  }
  for (const side of ["-wal", "-shm"]) fs.rmSync(`${stagedStore}${side}`, { force: true });
}


const PlanSchema = z.strictObject({
  v: z.literal(1),
  schema_version: z.int().min(1),
  state: z.enum(["preparing", "applying"]),
  uncertain: z.boolean().optional(),
  entries: z.array(
    z.strictObject({
      staged: z.string().max(200),
      target: z.string().max(4096),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      mode: z.int().min(0).max(0o777),
    }),
  ),
  said: z.array(z.string().max(500)),
});
type Plan = z.infer<typeof PlanSchema>;

const writePlan = (home: string, plan: Plan, env: NodeJS.ProcessEnv): void =>
  writeJsonAtomic(restorePlanPath(home), PlanSchema.parse(plan), {
    crashName: "restore-plan",
    env,
  });

function readPlan(home: string): Plan | "damaged" | undefined {
  let text: string;
  try {
    text = fs.readFileSync(restorePlanPath(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const plan = PlanSchema.safeParse(safeJson(text));
  return plan.success ? plan.data : "damaged";
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function applyEntry(home: string, e: Plan["entries"][number]): void {
  const staged = path.join(stagingDir(home), e.staged);
  if (!lstatOf(staged)) {
    if (lstatOf(e.target) && hashOf(e.target) === e.sha256) return;
    throw new Refused(
      "A file of the unfinished restore is missing, so Baoboo will not guess what is left to do. Nothing more was changed, and running the restore again stops at the same place. To see where things stand, run:\n  baoboo doctor",
    );
  }
  if (hashOf(staged) !== e.sha256)
    throw new Refused(
      "A file of the unfinished restore is damaged. Nothing more was changed, and running the restore again stops at the same place. To see where things stand, run:\n  baoboo doctor",
    );
  fs.mkdirSync(path.dirname(e.target), { recursive: true, mode: 0o700 });
  for (const side of ["-wal", "-shm", "-journal"]) fs.rmSync(`${e.target}${side}`, { force: true });
  const beside = `${e.target}.baoboo-restore`;
  fs.copyFileSync(staged, beside);
  fs.chmodSync(beside, e.mode);
  fsyncPath(beside);
  fs.renameSync(beside, e.target);
  fsyncPath(path.dirname(e.target));
  fs.rmSync(staged);
}

export function listSchemaBackups(
  home: string,
  d: SchemaDeps = {},
): Array<
  | { version: number; dir: string; usable: true }
  | { version: number; dir: string; usable: false; why: string }
> {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(home, MIGRATION_DIR));
  } catch {
    return [];
  }
  const dv = readDataVersion(home, d.version ?? versionInfo().version, d.schemaPlan ?? SCHEMA_PLAN);
  return names
    .map((n) => /^schema-([1-9][0-9]{0,3})$/.exec(n)?.[1])
    .filter((v): v is string => v !== undefined)
    .map(Number)
    .sort((a, b) => a - b)
    .map((version) => {
      const dir = schemaBackupDir(home, version);
      try {
        assertBackupOfThisUpdate(readBackup(home, version, d), dv, version);
        return { version, dir, usable: true as const };
      } catch (e) {
        const why = e instanceof Refused ? e.message : "it cannot be read";
        return { version, dir, usable: false as const, why };
      }
    });
}

export interface RestoreResult {
  code: number;
  lines: string[];
}

const usage = "usage: baoboo restore-data <release>   (for example: baoboo restore-data 0.2.10)";

export async function restoreData(o: {
  home: string;
  version: string | undefined;
  env?: NodeJS.ProcessEnv;
  deps?: SchemaDeps;
}): Promise<RestoreResult> {
  const env = o.env ?? process.env;
  const d = o.deps ?? {};
  try {
    return await restoreLocked(o.home, o.version, env, d);
  } catch (e) {
    if (e instanceof Refused) return { code: 1, lines: [e.message] };
    if (e instanceof GateRefusal) return { code: GATE_EXIT, lines: [e.message] };
    return {
      code: 1,
      lines: [
        `Baoboo could not finish the restore. Run the same command again to finish it; if it fails again, run:\n  baoboo doctor\nDetails: ${(e as Error).message.slice(0, 300)}`,
      ],
    };
  }
}

function assertNothingRuns(home: string): void {
  const held = holdersIn(home);
  if (held.length > 0 && held[0] === "a folder Baoboo could not look into")
    throw new Refused(
      "Baoboo could not check whether it is running on this computer (a folder Baoboo could not look into). Nothing was changed. If it runs, stop it with:\n  baoboo run --stop\nThen run the restore again.",
    );
  if (held.length > 0)
    throw new Refused(
      `Baoboo is running on this computer (${held[0]}). Nothing was changed. Stop it first, then run the restore again. To stop it, run:\n  baoboo run --stop`,
    );
}

async function restoreLocked(
  home: string,
  asked: string | undefined,
  env: NodeJS.ProcessEnv,
  d: SchemaDeps,
): Promise<RestoreResult> {
  if (asked === undefined) return { code: 1, lines: [usage] };
  const plan = d.schemaPlan ?? SCHEMA_PLAN;
  const version = /^[1-9][0-9]{0,3}$/.test(asked)
    ? Number(asked)
    : /^[0-9]{1,4}\.[0-9]{1,4}\.(?:[0-9]{1,4}|x)$/.test(asked)
      ? dataVersionOfRelease(asked)
      : undefined;
  if (version === undefined || !plan.forward.some((m) => m.from === version))
    throw new Refused(
      `Baoboo has no data version called "${asked.replace(/[^0-9A-Za-z./_-]/g, "").slice(0, 40)}" to go back to. Nothing was changed. Name the release you go back to, for example:\n  baoboo restore-data 0.2.10`,
    );

  const myVersion = d.version ?? versionInfo().version;
  const dv = readDataVersion(home, myVersion, plan);
  if (dv.kind === "newer") throw new GateRefusal("newer", newerSentence(dv));
  const journal = readJournal(home);
  if (dv.kind === "damaged" || journal.kind === "damaged")
    throw new GateRefusal("damaged", GATE_SENTENCES.damaged);

  assertNothingRuns(home);
  const pending = readPlan(home);
  if (pending && pending !== "damaged" && pending.schema_version !== version) {
    const target = releaseOfDataVersion(pending.schema_version) ?? String(pending.schema_version);
    throw new Refused(
      `Baoboo is in the middle of returning its data to ${releaseWords(pending.schema_version)}. Nothing was changed. First, run:\n  baoboo restore-data ${target}`,
    );
  }
  if (!pending && dv.kind === "absent")
    throw new Refused(
      "Baoboo's data on this computer is already in the form that release reads, so there is nothing to restore. Nothing was changed; you can install that release now.",
    );
  const onlyTidy = pending === "damaged" && dv.kind === "absent";
  const mayForget = (p: typeof pending): boolean => !!p && p !== "damaged" && !p.uncertain;
  if (!onlyTidy && !(pending && pending !== "damaged" && pending.state === "applying")) {
    try {
      assertBackupOfThisUpdate(readBackup(home, version, d), dv, version);
    } catch (e) {
      if (mayForget(pending)) forgetPreparedRestore(home);
      throw e;
    }
  }

  const release = acquireLock(path.join(home, "runner.lock"), "restore-data");
  if (!release)
    throw new Refused(
      "Another Baoboo command is working on this data right now. Nothing was changed. Wait for it to finish, or stop Baoboo by running:\n  baoboo run --stop\nThen run the restore again.",
    );
  const engines: Array<() => void> = [];
  try {
    for (const device of agentFolders(home)) {
      const rel = acquireLock(path.join(home, "agents", device, "engine.lock"), "restore-data");
      if (!rel)
        throw new Refused(
          "One of your AIs is online in another Baoboo process. Nothing was changed. Stop it: press Ctrl-C where it runs, or run:\n  baoboo run --stop\nThen run the restore again.",
        );
      engines.push(rel);
    }
    if (onlyTidy) {
      fs.rmSync(schemaBackupDir(home, version), { recursive: true, force: true });
      forgetPreparedRestore(home);
      return {
        code: 0,
        lines: [`Baoboo's data on this computer is back to ${releaseWords(version)}.`],
      };
    }
    const now = readPlan(home);
    const uncertain = now === "damaged" || (!!now && !!now.uncertain);
    let final: Plan;
    try {
      final =
        now && now !== "damaged" && now.state === "applying"
          ? now
          : await prepare(home, version, env, d, plan, uncertain);
    } catch (e) {
      if (!uncertain) forgetPreparedRestore(home);
      if (e instanceof Refused) throw e;
      throw new Refused(
        `Baoboo could not prepare the restore. Nothing was changed. Try again; if it happens again, run:\n  baoboo doctor\nDetails: ${(e as Error).message.slice(0, 300)}`,
      );
    }
    crashPoint("restore:applying", env);
    final.entries.forEach((e, i) => {
      applyEntry(home, e);
      crashPoint(`restore:applied-${i}`, env);
    });
    if (!final.entries.some((e) => e.target === dataVersionPath(home)))
      fs.rmSync(dataVersionPath(home), { force: true });
    crashPoint("restore:record-removed", env);
    fs.rmSync(schemaBackupDir(home, version), { recursive: true, force: true });
    fs.rmSync(stagingDir(home), { recursive: true, force: true });
    fs.rmSync(restorePlanPath(home), { force: true });
    crashPoint("restore:done", env);
    return { code: 0, lines: final.said };
  } finally {
    engines.splice(0).forEach((r) => r());
    release();
  }
}

function assertBackupOfThisUpdate(m: Manifest, dv: DataVersionRead, version: number): void {
  if (dv.kind === "ok" && dv.record.schema_backups?.[version] === m.id) return;
  throw new Refused(
    "This backup is not the one made for the data on this computer now, so restoring it could lose newer data. Keep using this Baoboo as it is. Nothing was changed.",
  );
}

function forgetPreparedRestore(home: string): void {
  fs.rmSync(stagingDir(home), { recursive: true, force: true });
  fs.rmSync(restorePlanPath(home), { force: true });
}

async function prepare(
  home: string,
  version: number,
  env: NodeJS.ProcessEnv,
  d: SchemaDeps,
  schemaPlan: SchemaPlan,
  uncertain: boolean,
): Promise<Plan> {
  const manifest = readBackup(home, version, d);
  assertBackupOfThisUpdate(
    manifest,
    readDataVersion(home, d.version ?? versionInfo().version, schemaPlan),
    version,
  );
  const live = readLive(home);
  const base = {
    v: 1 as const,
    schema_version: version,
    ...(uncertain ? { uncertain: true } : {}),
  };
  writePlan(home, { ...base, state: "preparing", entries: [], said: [] }, env);
  crashPoint("restore:planned", env);

  const dir = schemaBackupDir(home, version);
  const staging = stagingDir(home);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 });
  const entries: Plan["entries"] = [];
  const stage = (name: string, target: string, mode: number): void => {
    const file = path.join(staging, name);
    fs.chmodSync(file, 0o600);
    fsyncPath(file);
    entries.push({ staged: name, target, sha256: hashOf(file), mode });
  };

  const { text, keep, gone, away } = settingsForRestore(
    fs.readFileSync(path.join(dir, "config.yaml"), "utf8"),
    live,
    version,
    schemaPlan,
  );
  fs.writeFileSync(path.join(staging, "config.yaml"), text, { mode: 0o600 });
  stage("config.yaml", path.join(home, "config.yaml"), 0o600);

  const restored: string[] = [];
  for (const row of keep) {
    const device = String(row.device_id);
    const rel = `agents/${device}/store.db`;
    if (!manifest.files[rel]) continue;
    const name = `store-${device}.db`;
    const file = path.join(staging, name);
    fs.copyFileSync(path.join(dir, rel), file);
    fs.chmodSync(file, 0o600);
    applyLiveAccess(file, path.join(home, "agents", device, "store.db"));
    stage(name, path.join(home, "agents", device, "store.db"), 0o600);
    restored.push(labelOf(row));
  }

  const svc = serviceFile(env, d);
  const svcRel = svc ? `service/${path.basename(svc)}` : undefined;
  let serviceBack = false;
  if (svc && svcRel && manifest.files[svcRel] && lstatOf(svc)?.isFile()) {
    fs.copyFileSync(path.join(dir, svcRel), path.join(staging, "service"));
    stage("service", svc, manifest.files[svcRel].mode & 0o644);
    serviceBack = true;
  }
  if (manifest.files["data-version.json"]) {
    fs.copyFileSync(path.join(dir, "data-version.json"), path.join(staging, "data-version.json"));
    stage("data-version.json", dataVersionPath(home), 0o600);
  }
  fsyncPath(staging);

  const added = live.rows.filter((l) => !keep.some((k) => sameAi(k, l))).map(labelOf);
  const notBack = added.filter((a) => !gone.includes(a) && !away.includes(a));
  const said = [
    `Baoboo's data on this computer is back to ${releaseWords(version)}. Restored from the backup:`,
    ...restored.map((a) => `  - the messages and records of ${formatBaobooId(a)}`),
    ...(serviceBack ? ["  - the item that starts Baoboo when you log in"] : []),
    `The message copies and records listed above are back to how they were on ${whenWords(manifest.at)}.`,
    "Not restored, on purpose:",
    "  - your settings: they stay as they are today",
    "  - who can use your AIs: today's list stays in force, so nobody you took off gets access back",
    ...gone.map(
      (a) => `  - ${formatBaobooId(a)}: you removed or stopped it after this backup was made`,
    ),
    ...away.map(
      (a) =>
        `  - ${formatBaobooId(a)}: it was stopped here while its owner was signed out; to use it here again, sign in to the Baoboo app, open it in My AIs, choose Settings, then Connect another computer`,
    ),
    ...notBack.map(
      (a) =>
        `  - ${formatBaobooId(a)}: it was added after this backup was made; if you need it, open it in My AIs in the Baoboo app, choose Settings, then Connect another computer`,
    ),
    "  - the keys of your AIs, and the settings of your other apps",
    `Now use the installer for the release that matches this data. If you don't have it, contact info@heybaoboo.com before starting Baoboo again.`,
  ];
  const plan: Plan = { ...base, state: "applying", entries, said };
  writePlan(home, plan, env);
  crashPoint("restore:staged", env);
  return plan;
}


export function expireSchemaBackups(o: { home: string; now?: Date }): number[] {
  const now = (o.now ?? new Date()).getTime();
  const removed: number[] = [];
  const root = path.join(o.home, MIGRATION_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch {
    return [];
  }
  for (const name of names) {
    const m = /^schema-([1-9][0-9]{0,3})$/.exec(name);
    if (!m) continue;
    const dir = path.join(root, name);
    const made = (safeJson(readText(path.join(dir, MANIFEST))) as { at?: unknown } | undefined)?.at;
    const at = typeof made === "string" ? Date.parse(made) : Number.NaN;
    const since = Number.isNaN(at) ? fs.lstatSync(dir).mtimeMs : at;
    if (now - since < SCHEMA_BACKUP_KEEP_MS) continue;
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(Number(m[1]));
  }
  return removed;
}

const readText = (file: string): string => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

function settingsWithout(file: string, device: string): string | undefined {
  const doc = YAML.parse(readText(file)) as { agents?: Row[] } | null;
  if (!doc || !Array.isArray(doc.agents) || !doc.agents.some((r) => r.device_id === device))
    return undefined;
  return YAML.stringify({ ...doc, agents: doc.agents.filter((r) => r.device_id !== device) });
}

export function purgeAiFromBackups(home: string, device: string): string[] {
  if (!/^[0-9A-Za-z-]{1,64}$/.test(device)) return [];
  const root = path.join(home, MIGRATION_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(root);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? [] : [root];
  }
  const failed: string[] = [];
  for (const name of names) {
    const dir = path.join(root, name);
    try {
      if (/^schema-\d+\.(?:next|old)$/.test(name)) fs.rmSync(dir, { recursive: true, force: true });
      else if (/^(?:schema-\d+|backup-.+)$/.test(name) && fs.lstatSync(dir).isDirectory())
        purgeFolder(dir, device, name.startsWith("schema-"));
    } catch {
      failed.push(dir);
    }
  }
  return failed;
}

function purgeFolder(dir: string, device: string, schema: boolean): void {
  const agentDir = path.join(dir, "agents", device);
  const file = path.join(dir, MANIFEST);
  const m = safeJson(readText(file)) as
    | { files?: Record<string, unknown>; origins?: Record<string, unknown>; list_hashes?: Row }
    | undefined;
  if (m?.files) {
    const inFolder = (rel: string): boolean => rel.split(/[\\/]/)[1] === device;
    for (const rel of Object.keys(m.files)) if (inFolder(rel)) delete m.files[rel];
    for (const rel of Object.keys(m.origins ?? {})) if (inFolder(rel)) delete m.origins![rel];
    if (m.list_hashes) delete m.list_hashes[device];
    const settings = path.join(dir, "config.yaml");
    const text = settingsWithout(settings, device);
    if (text !== undefined) {
      fs.writeFileSync(settings, text, { mode: 0o600 });
      const hash = sha256(text);
      const had = m.files["config.yaml"];
      m.files["config.yaml"] = schema ? { ...(had as Row), sha256: hash } : hash;
    }
    writeJsonAtomic(file, m);
  }
  fs.rmSync(agentDir, { recursive: true, force: true });
}
