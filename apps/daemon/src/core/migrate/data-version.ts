// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { testOnlyEnv } from "../buildflags.js";
import { compareVersions } from "../../version.js";

export const DATA_SCHEMA_VERSION = 4;

export const FIRST_RECORDED_VERSION = 2;

export interface ForwardMigration {
  from: number;
  to: number;
  rowFieldsAdded?: readonly string[];
  topFieldsAdded?: readonly string[];
}

export const FORWARD_MIGRATIONS: readonly ForwardMigration[] = [
  { from: 1, to: 2, rowFieldsAdded: ["desired", "host"], topFieldsAdded: ["version"] },
  { from: 2, to: 3 },
  { from: 3, to: 4 },
];

export const RELEASED_DATA_SCHEMAS: readonly { release: string; version: number }[] = [
  { release: "0.2.x", version: 1 },
  { release: "0.3.x", version: 2 },
  { release: "0.3.0", version: 2 },
  { release: "0.3.1", version: 3 },
];

export function dataVersionOfRelease(name: string): number | undefined {
  const target = /^0\.2\.\d{1,4}$/.test(name) ? "0.2.x" : name;
  return RELEASED_DATA_SCHEMAS.find((r) => r.release === target)?.version;
}

export function releaseOfDataVersion(v: number): string | undefined {
  return RELEASED_DATA_SCHEMAS.find((r) => r.version === v)?.release;
}

export interface SchemaPlan {
  current: number;
  forward: readonly ForwardMigration[];
}
export const SCHEMA_PLAN: SchemaPlan = {
  current: DATA_SCHEMA_VERSION,
  forward: FORWARD_MIGRATIONS,
};

export function forwardPath(
  from: number,
  to: number = DATA_SCHEMA_VERSION,
  chain: readonly ForwardMigration[] = FORWARD_MIGRATIONS,
): ForwardMigration[] {
  const out: ForwardMigration[] = [];
  for (let at = from; at < to;) {
    const hop = chain.find((m) => m.from === at);
    if (!hop || hop.to <= at) throw new Error(`no migration leads from data version ${at}`);
    out.push(hop);
    at = hop.to;
  }
  return out;
}

const hasForwardPath = (from: number, plan: SchemaPlan): boolean => {
  try {
    forwardPath(from, plan.current, plan.forward);
    return true;
  } catch {
    return false;
  }
};
export const STORE_USER_VERSION = 2;

export const DATA_VERSION_FILE = "data-version.json";
export const dataVersionPath = (home: string): string => path.join(home, DATA_VERSION_FILE);

export const STEP_STATES = ["done", "quarantined", "unavailable", "failed"] as const;
export type StepState = (typeof STEP_STATES)[number];

const VersionString = z.string().regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/);

export const StepRecordSchema = z
  .object({ state: z.enum(STEP_STATES), failures: z.number().int().min(0) })
  .loose();
export type StepRecord = z.infer<typeof StepRecordSchema>;

export const DataVersionSchema = z
  .object({
    v: z.literal(1),
    format: z.number().int(),
    state: z.enum(["migrating", "complete"]),
    from: z.string().min(1).max(32),
    written_by: VersionString,
    min_reader: VersionString,
    generation: z.number().int().min(1),
    steps: z.record(z.string().min(1).max(64), StepRecordSchema),
    schema_backups: z.record(z.string().max(8), z.string().max(64)).optional(),
  })
  .loose();
export type DataVersion = z.infer<typeof DataVersionSchema>;

export type RecordRead<T> =
  { kind: "absent" } | { kind: "ok"; record: T } | { kind: "damaged"; file: string; why: string };

export type DataVersionRead =
  | RecordRead<DataVersion>
  | { kind: "newer"; written_by: string; schema_ahead?: true; install_at_least?: string };

export function readJsonRecord<T>(file: string, schema: z.ZodType<T>): RecordRead<T> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return {
      kind: "damaged",
      file,
      why: "cannot be read (Baoboo may not have permission to open it)",
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "damaged", file, why: "is cut short or damaged" };
  }
  const r = schema.safeParse(raw);
  if (!r.success)
    return {
      kind: "damaged",
      file,
      why: "is not in the form Baoboo expects",
    };
  return { kind: "ok", record: r.data };
}

export function readDataVersion(
  home: string,
  myVersion: string,
  plan: SchemaPlan = SCHEMA_PLAN,
): DataVersionRead {
  const file = dataVersionPath(home);
  const first = readJsonRecord(file, z.unknown());
  if (first.kind !== "ok") return first;
  const raw = first.record as {
    v?: unknown;
    format?: unknown;
    min_reader?: unknown;
    written_by?: unknown;
  } | null;
  if (raw && typeof raw === "object") {
    const writtenBy = cleanVersion(raw.written_by);
    if (typeof raw.v === "number" && Number.isInteger(raw.v) && raw.v > 1)
      return { kind: "newer", written_by: writtenBy };
    if (typeof raw.format === "number" && raw.format > plan.current) {
      const helps = [raw.min_reader, raw.written_by].find(
        (v) =>
          typeof v === "string" &&
          VersionString.safeParse(v).success &&
          compareVersions(v, myVersion) > 0,
      ) as string | undefined;
      return {
        kind: "newer",
        written_by: writtenBy,
        schema_ahead: true,
        ...(helps ? { install_at_least: helps } : {}),
      };
    }
    if (
      typeof raw.format === "number" &&
      raw.format !== plan.current &&
      (raw.format < FIRST_RECORDED_VERSION || !hasForwardPath(raw.format, plan))
    )
      return { kind: "damaged", file, why: "names a data version that never had a record" };
    if (
      typeof raw.min_reader === "string" &&
      VersionString.safeParse(raw.min_reader).success &&
      compareVersions(raw.min_reader, myVersion) > 0
    )
      return { kind: "newer", written_by: writtenBy };
  }
  return readJsonRecord(file, DataVersionSchema);
}

export const restorePlanPath = (home: string): string =>
  path.join(home, "migration", "restore-plan.json");

export function unfinishedRestore(home: string): number | undefined {
  let text: string;
  try {
    text = fs.readFileSync(restorePlanPath(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return 0;
  }
  try {
    const v = (JSON.parse(text) as { schema_version?: unknown } | null)?.schema_version;
    return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

export function cleanVersion(v: unknown): string {
  const s = typeof v === "string" ? v.replace(/[^0-9A-Za-z.+-]/g, "").slice(0, 32) : "";
  return s || "unknown";
}

export function newDataVersion(o: {
  from: string;
  myVersion: string;
  format?: number;
}): DataVersion {
  return {
    v: 1,
    format: o.format ?? DATA_SCHEMA_VERSION,
    state: "migrating",
    from: o.from,
    written_by: o.myVersion,
    min_reader: o.myVersion,
    generation: 1,
    steps: {},
  };
}


function fsyncPath(p: string, flags: string): void {
  let fd: number | undefined;
  try {
    fd = fs.openSync(p, flags);
    fs.fsyncSync(fd);
  } catch (e) {
    if (!(process.platform === "win32" && flags === "r")) throw e;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function writeJsonAtomic(
  file: string,
  value: unknown,
  o: { crashName?: string; env?: NodeJS.ProcessEnv } = {},
): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next = `${file}.next`;
  const fd = fs.openSync(next, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (o.crashName) crashPoint(`${o.crashName}:next`, o.env);
  fs.renameSync(next, file);
  fsyncPath(dir, "r");
  if (o.crashName) crashPoint(`${o.crashName}:written`, o.env);
}

export function writeDataVersion(home: string, record: DataVersion, env?: NodeJS.ProcessEnv): void {
  writeJsonAtomic(dataVersionPath(home), DataVersionSchema.parse(record), {
    crashName: "data-version",
    env,
  });
}


export const CRASH_AT_ENV = "BAOBOO_TEST_CRASH_AT";

const crashHits = new Map<string, number>();
export function crashPoint(name: string, env: NodeJS.ProcessEnv = process.env): void {
  const at = testOnlyEnv(env, "BAOBOO_TEST_CRASH_AT");
  if (!at) return;
  const n = (crashHits.get(name) ?? 0) + 1;
  crashHits.set(name, n);
  if (at !== name && at !== `${name}#${n}`) return;
  try {
    fs.writeSync(2, `crash point ${at}\n`);
  } catch {
  }
  process.kill(process.pid, "SIGKILL");
}
