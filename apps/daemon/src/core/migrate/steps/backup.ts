// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { entryApps, entryFiles } from "../../../commands/tools.js";
import { serviceFileOf } from "../../../commands/service.js";
import { MIGRATION_DIR } from "../journal.js";
import type { MigrationStep, StepContext } from "../runner.js";
import {
  aisOf,
  fsyncFileAndDir,
  kvOf,
  nowOf,
  present,
  sha256,
  versionOf,
  sha256File,
  userHomeOf,
  withStoreRead,
  type StepDeps,
} from "./common.js";

export const BACKUP_PREFIX = "backup-";
const MANIFEST = "manifest.json";
const SPACE_MARGIN = 20 * 1024 * 1024;

const ManifestSchema = z.strictObject({
  v: z.literal(1),
  from: z.string(),
  by: z.string(),
  at: z.string(),
  files: z.record(z.string(), z.string()),
  origins: z.record(z.string(), z.string()),
  tool_hashes: z.record(z.string(), z.string()),
  list_hashes: z.record(z.string(), z.string()),
});
type Manifest = z.infer<typeof ManifestSchema>;

export const SPACE_SENTENCE = (needMb: number): string =>
  `There is not enough free disk space to back up Baoboo's data before the update (about ${needMb} MB needed). Free some space; Baoboo tries again at its next start.`;

const backupRoot = (home: string): string => path.join(home, MIGRATION_DIR);

export function listBackups(home: string): Array<{ dir: string; manifest?: Manifest }> {
  let names: string[];
  try {
    names = fs
      .readdirSync(backupRoot(home), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith(BACKUP_PREFIX))
      .map((e) => e.name)
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.map((n) => {
    const dir = path.join(backupRoot(home), n);
    try {
      const m = ManifestSchema.safeParse(
        JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), "utf8")),
      );
      return m.success ? { dir, manifest: m.data } : { dir };
    } catch {
      return { dir };
    }
  });
}

function backupHolds(dir: string, m: Manifest): boolean {
  return Object.entries(m.files).every(([rel, h]) => sha256File(path.join(dir, rel)) === h);
}

export interface BackupOptions {
  changedSince?: (ctx: StepContext, m: Manifest, latest: { dir: string }) => boolean;
}

export function backupStep(d: StepDeps, o: BackupOptions = {}): MigrationStep {
  const sources = (ctx: StepContext): Array<{ rel: string; file: string; db?: boolean }> => {
    const out: Array<{ rel: string; file: string; db?: boolean }> = [
      { rel: "config.yaml", file: path.join(ctx.home, "config.yaml") },
    ];
    for (const ai of aisOf(ctx.home))
      out.push({
        rel: path.join("agents", ai.agent.device_id, "store.db"),
        file: ai.storeFile,
        db: true,
      });
    const svc = serviceFileOf(
      { platform: d.platform ?? process.platform, userHome: userHomeOf(ctx, d), env: ctx.env },
      ctx.env,
    );
    if (svc) out.push({ rel: path.join("service", path.basename(svc)), file: svc });
    return out.filter((s) => present(s.file));
  };
  const toolFiles = (ctx: StepContext): string[] =>
    entryFiles(
      userHomeOf(ctx, d),
      entryApps(aisOf(ctx.home).flatMap((a) => (a.agent.app ? [a.agent.app] : []))),
      { baobooHome: ctx.home, env: ctx.env },
    );

  return {
    id: "backup",
    thing: "the backup of Baoboo's data",
    needs: ["preflight"],
    verify: (ctx) => {
      const all = listBackups(ctx.home);
      if (all.some((b) => !b.manifest)) return false;
      const latest = all.at(-1);
      if (!latest?.manifest || !backupHolds(latest.dir, latest.manifest)) return false;
      return !(o.changedSince?.(ctx, latest.manifest, latest) ?? false);
    },
    run: async (ctx) => {
      for (const b of listBackups(ctx.home))
        if (!b.manifest) fs.rmSync(b.dir, { recursive: true, force: true });
      const src = sources(ctx);
      const need = src.reduce((n, s) => n + fs.statSync(s.file).size, 0) + SPACE_MARGIN;
      fs.mkdirSync(backupRoot(ctx.home), { recursive: true, mode: 0o700 });
      const free = freeBytes(backupRoot(ctx.home));
      if (free !== undefined && free < need)
        throw new Error(SPACE_SENTENCE(Math.ceil(need / 1048576)));
      const from = "0.2.x";
      const at = nowOf(d).toISOString();
      const base = path.join(
        backupRoot(ctx.home),
        `${BACKUP_PREFIX}${from}-${at.replace(/[:.]/g, "-")}`,
      );
      let dir = base;
      for (let n = 2; present(dir); n++) dir = `${base}-${n}`;
      fs.mkdirSync(dir, { recursive: false, mode: 0o700 });
      const files: Record<string, string> = {};
      const origins: Record<string, string> = {};
      for (const s of src) {
        const target = path.join(dir, s.rel);
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        if (s.db) {
          const db = new Database(s.file, { readonly: true, fileMustExist: true });
          try {
            await db.backup(target);
          } finally {
            db.close();
          }
          const copy = new Database(target, { readonly: true, fileMustExist: true });
          try {
            const r = copy.pragma("integrity_check", { simple: true });
            if (r !== "ok")
              throw new Error(`the copy of ${s.file} does not pass its check (${String(r)})`);
          } finally {
            copy.close();
          }
        } else fs.copyFileSync(s.file, target, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(target, 0o600);
        fsyncFileAndDir(target);
        const h = sha256File(target);
        if (!h) throw new Error(`the copy of ${s.file} cannot be read back`);
        if (!s.db && h !== sha256File(s.file))
          throw new Error(`${s.file} changed while it was copied`);
        files[s.rel] = h;
        origins[s.rel] = s.file;
        ctx.crash(`copied-${s.rel.replace(/[^A-Za-z0-9.-]/g, "_")}`);
      }
      const tool_hashes: Record<string, string> = {};
      for (const f of toolFiles(ctx)) tool_hashes[f] = sha256File(f) ?? "absent";
      const list_hashes: Record<string, string> = {};
      for (const ai of aisOf(ctx.home)) list_hashes[ai.agent.device_id] = listHash(ai.storeFile);
      const m: Manifest = {
        v: 1,
        from,
        by: versionOf(d),
        at,
        files,
        origins,
        tool_hashes,
        list_hashes,
      };
      const mf = path.join(dir, MANIFEST);
      const tmp = `${mf}.next`;
      fs.writeFileSync(tmp, JSON.stringify(ManifestSchema.parse(m), null, 2) + "\n", {
        mode: 0o600,
      });
      fsyncFileAndDir(tmp);
      fs.renameSync(tmp, mf);
      fsyncFileAndDir(mf);
      ctx.crash("manifest");
    },
  };
}

function freeBytes(dir: string): number | undefined {
  try {
    const s = fs.statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

export function manifestHashOf(m: Manifest, file: string): string | undefined {
  for (const [rel, orig] of Object.entries(m.origins)) if (orig === file) return m.files[rel];
  return undefined;
}

export function listHash(storeFile: string): string {
  const raw = withStoreRead(storeFile, (db) => kvOf(db, "bind.roster"));
  return raw === undefined ? "none" : sha256(raw);
}

export type { Manifest };
