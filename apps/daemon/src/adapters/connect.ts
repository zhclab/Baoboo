// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { driveAway } from "../core/drive.js";
import { userHome } from "../core/host-paths.js";
import { execFile, execFileSync } from "../core/host-spawn.js";
import {
  locateHostConfig,
  relocationMustExist,
  type HostLocation,
  type LocateInput,
} from "../core/host-config.js";
import { toToml } from "./mcp-attach.js";
import { isEmptyObject, removeMember, setMember } from "./json-edit.js";
import { tomlComments, tomlDefines } from "./toml-keys.js";
import { ENTRY_ID_ENV, HOST_FILE_ENV, entryLaunchId } from "./host-locations.js";
import type { AppPreset, ConfigTarget } from "./apps/types.js";
import { type Update, bomOf, linkTarget, updateFile, withoutBom } from "../core/replace-file.js";
import { selfEntry } from "../core/buildflags.js";

export const SERVER_NAME = "baoboo";
const BEGIN = "# >>> baoboo managed (baoboo connect) >>>";
const END = "# <<< baoboo managed <<<";

export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i]!;
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inStr = false;
      i++;
    } else if (c === '"') {
      inStr = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      if (c === "}" || c === "]") out = out.replace(/,(\s*)$/, "$1");
      out += c;
      i++;
    }
  }
  return JSON.parse(withoutBom(out));
}

export interface WriteResult {
  path: string;
  location: HostLocation;
  backup?: string;
  created: boolean;
  changed: boolean;
  replaced?: boolean;
  verified: boolean;
}

export interface Where extends LocateInput {
  at?: HostLocation;
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
}


export const BACKUP_KEEP = 3;
const BACKUP_SUFFIX = /\.baoboo-backup-(\d{14})(?:-(\d+))?$/;

export function listBackups(file: string): string[] {
  return listBackupsChecked(file).names;
}

export function listBackupsChecked(file: string): { names: string[]; readable: boolean } {
  let real = file;
  try {
    real = linkTarget(file);
  } catch {
  }
  const dir = path.dirname(real);
  const base = path.basename(real);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (e) {
    return { names: [], readable: (e as NodeJS.ErrnoException).code === "ENOENT" };
  }
  const sorted = names
    .filter((n) => n.startsWith(`${base}.baoboo-backup-`) && n.length > base.length)
    .map((n) => ({ n, m: BACKUP_SUFFIX.exec(n.slice(base.length)) }))
    .filter((x): x is { n: string; m: RegExpExecArray } => x.m !== null && x.m.index === 0)
    .sort((a, b) =>
      a.m[1] !== b.m[1] ? (a.m[1]! < b.m[1]! ? -1 : 1) : Number(a.m[2] ?? 0) - Number(b.m[2] ?? 0),
    )
    .map((x) => path.join(dir, x.n));
  return { names: sorted, readable: true };
}

function sameBytes(a: string, b: string): boolean {
  try {
    const x = fs.readFileSync(a);
    const y = fs.readFileSync(b);
    return x.equals(y);
  } catch {
    return false;
  }
}

function backup(file: string): string | undefined {
  if (!fs.existsSync(file)) return undefined;
  const before = listBackups(file);
  const newest = before[before.length - 1];
  if (newest && sameBytes(file, newest)) return newest;
  let b = `${file}.baoboo-backup-${stamp()}`;
  for (let n = 1; fs.existsSync(b); n++) b = `${file}.baoboo-backup-${stamp()}-${n}`;
  fs.copyFileSync(file, b);
  const after = listBackups(file);
  if (after.length === BACKUP_KEEP + 2) fs.rmSync(after[1]!, { force: true });
  return b;
}

export function surplusBackups(
  file: string,
  listing?: readonly string[],
): { files: string[]; bytes: number } {
  const all = listing ?? listBackups(file);
  const files = all.length > BACKUP_KEEP + 1 ? all.slice(1, all.length - BACKUP_KEEP) : [];
  let bytes = 0;
  for (const f of files)
    try {
      bytes += fs.statSync(f).size;
    } catch {
    }
  return { files, bytes };
}

export function removeSurplusBackups(
  file: string,
  listing?: readonly string[],
): {
  removed: number;
  bytes: number;
  failed: number;
} {
  const { files, bytes } = surplusBackups(file, listing);
  let removed = 0;
  let failed = 0;
  for (const f of files)
    try {
      fs.rmSync(f);
      removed++;
    } catch {
      failed++;
    }
  return { removed, bytes, failed };
}

function parseJsonText(
  file: string,
  text: string | undefined,
  jsonc: boolean,
): Record<string, unknown> {
  if (text === undefined || text.trim() === "") return {};
  const v = jsonc ? parseJsonc(text) : JSON.parse(withoutBom(text));
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error(
      `Baoboo couldn't read the settings file at ${file}, so nothing was changed. Keep a copy, fix the file, then run the original command again.`,
    );
  return v as Record<string, unknown>;
}

function child(
  obj: Record<string, unknown>,
  key: string[],
  create: boolean,
): Record<string, unknown> | undefined {
  let cur = obj;
  for (const k of key) {
    let next = cur[k];
    if (next === undefined && create) next = cur[k] = {};
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      if (!create) return undefined;
      throw new Error(
        "The app's settings file has its list of tools in a shape Baoboo can't add to, so nothing was changed. Fix that part of the file, then run this again. To see where it is, run:\n  baoboo connect <app> --print",
      );
    }
    cur = next as Record<string, unknown>;
  }
  return cur;
}

export function locate(t: ConfigTarget, w: Where = {}): HostLocation {
  if (w.at) {
    if (w.at.key !== t.host) throw new Error(`a ${w.at.key} location was given for ${t.host}`);
    return w.at;
  }
  return locateHostConfig(t.host, w);
}

export function targetPath(t: ConfigTarget, home?: string, w: Where = {}): string {
  return locate(t, { ...w, ...(home !== undefined ? { home } : {}) }).file;
}

export function readTomlEntry(
  text: string,
): { command: string; args: string[]; env?: Record<string, string> } | undefined {
  const at = findBlock(text);
  if (!at) return undefined;
  const block = text.slice(...at);
  try {
    const command = JSON.parse(/^command = (".*")$/m.exec(block)?.[1] ?? "null") as unknown;
    const args = JSON.parse(/^args = (\[.*\])$/m.exec(block)?.[1] ?? "null") as unknown;
    if (typeof command !== "string" || !Array.isArray(args)) return undefined;
    const envStart = block.search(/^\[[^\]]*\.env\]$/m);
    let env: Record<string, string> | undefined;
    if (envStart >= 0) {
      env = {};
      for (const line of block.slice(envStart).split("\n").slice(1)) {
        const m = /^("?[A-Za-z0-9_]+"?) = (".*")$/.exec(line.trim());
        if (!m) break;
        env[m[1]!.replace(/"/g, "")] = JSON.parse(m[2]!) as string;
      }
    }
    return { command, args: args as string[], ...(env ? { env } : {}) };
  } catch {
    return undefined;
  }
}

export function readEntryAt(
  t: ConfigTarget,
  file: string,
  name: string = SERVER_NAME,
): Record<string, unknown> | undefined | "unreadable" {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "unreadable";
  }
  if (t.format === "toml-block") {
    if (!findBlock(text))
      return tomlComments(text).open && text.includes(BEGIN) ? "unreadable" : undefined;
    return readTomlEntry(text) ?? "unreadable";
  }
  if (!text.trim()) return undefined;
  let cur: unknown;
  try {
    cur = t.format === "jsonc" ? parseJsonc(text) : JSON.parse(withoutBom(text));
  } catch {
    return "unreadable";
  }
  for (const k of [...t.key, name]) {
    if (!cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur && typeof cur === "object" && !Array.isArray(cur)
    ? (cur as Record<string, unknown>)
    : undefined;
}

export function entryPresent(
  t: ConfigTarget,
  file: string,
  name: string = SERVER_NAME,
): boolean | "unreadable" {
  const e = readEntryAt(t, file, name);
  if (e === "unreadable") return "unreadable";
  if (e) return true;
  if (t.format !== "toml-block") return false;
  try {
    return tomlDefines(fs.readFileSync(file, "utf8"), [...t.key, name]) === "entry";
  } catch {
    return false;
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return (
    ka.length === kb.length &&
    ka.every(
      (k, i) =>
        k === kb[i] &&
        sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    )
  );
}

export function entryIsThere(
  t: ConfigTarget,
  file: string,
  entry: Record<string, unknown>,
  name: string = SERVER_NAME,
): boolean {
  const got = readEntryAt(t, file, name);
  if (!got || got === "unreadable") return false;
  if (t.format !== "toml-block") return sameJson(got, entry);
  return (
    got.command === entry.command &&
    sameJson(got.args, entry.args) &&
    sameJson(got.env ?? {}, (entry.env as Record<string, unknown> | undefined) ?? {})
  );
}

function findBlock(text: string): [number, number] | undefined {
  const { at } = tomlComments(text);
  const begins = at.filter((p) => text.startsWith(BEGIN, p));
  const end = at.find((p) => p > (begins[0] ?? Infinity) && text.startsWith(END, p));
  return end === undefined ? undefined : [begins.filter((p) => p < end).at(-1)!, end];
}

function aroundBlock(text: string): [string, string] | undefined {
  const at = findBlock(text);
  if (!at) return undefined;
  return [text.slice(0, at[0]), text.slice(at[1] + END.length).replace(/^\r?\n/, "")];
}

function stripBlock(text: string): string {
  const around = aroundBlock(text);
  if (!around) return text;
  const [before, after] = around;
  const spaced = after === "" ? before.endsWith("\n") : /\n\r?\n$/.test(before);
  return (spaced ? before.slice(0, -1) : before) + after;
}

function isAsBefore(target: string, candidate: string): boolean {
  return listBackups(target).some((b) => {
    try {
      return fs.readFileSync(b, "utf8") === candidate;
    } catch {
      return false;
    }
  });
}

function withoutEntry(target: string, text: string, key: string[], name: string): string {
  let out = text;
  for (let prev = ""; prev !== out;) {
    prev = out;
    out = removeMember(out, [...key, name]);
  }
  let shorter = out;
  for (let depth = key.length; depth > 0; depth--) {
    if (!isEmptyObject(shorter, key.slice(0, depth))) break;
    shorter = removeMember(shorter, key.slice(0, depth));
    if (isAsBefore(target, shorter)) return shorter;
  }
  const blank = listBackups(target).find((b) => fs.readFileSync(b, "utf8").trim() === "");
  return blank && shorter.trim() === "{}" ? fs.readFileSync(blank, "utf8") : out;
}

export function writeEntry(
  t: ConfigTarget,
  entry: Record<string, unknown>,
  o: Where & { name?: string } = {},
): WriteResult {
  const name = o.name ?? SERVER_NAME;
  const fromImage = diskImageRefusal(entryProgram(entry), "the Baoboo tools were not set up");
  if (fromImage) throw new Error(fromImage);
  const location = locate(t, o);
  if (location.uncertain)
    throw new Error(
      `${location.uncertain.join(", ")} is set, and Baoboo has not checked where this app then reads its settings, so it wrote nothing. To see the entry to add by hand, run:\n  baoboo connect <app> --print`,
    );
  const file = location.file;
  if (location.dir && relocationMustExistFor(t) && !fs.existsSync(location.dir))
    throw new Error(
      `The folder ${location.variable} names (${location.dir}) does not exist, so the app would not start with it. Create that folder or fix ${location.variable}, then run this again.`,
    );
  if (t.requireDir && !fs.existsSync(path.dirname(file)))
    throw new Error(
      `Baoboo can't find this app's settings folder (${path.dirname(file)}). Install the app and open it once, then run this again.`,
    );
  let wrote: string | undefined;
  const done = (r: Omit<WriteResult, "location" | "verified" | "path">): WriteResult => ({
    path: file,
    location,
    ...r,
    verified:
      entryIsThere(t, file, entry, name) &&
      (wrote === undefined || fs.readFileSync(file, "utf8") === wrote),
  });
  const target = linkTarget(file);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const r = updateFile<Omit<WriteResult, "location" | "verified" | "path">>(target, (current) => {
    const nowExisted = current !== undefined;
    if (t.format === "toml-block") {
      const text = current ?? "";
      const keyFull = [...t.key, name];
      const nested = keyFull.reduceRight<Record<string, unknown>>(
        (acc, k) => ({ [k]: acc }),
        entry,
      );
      const block = `${BEGIN}\n${toToml(nested).trimEnd()}\n${END}`;
      const around = aroundBlock(text);
      const other = tomlDefines(around ? around.join("") : text, keyFull);
      if (other === "entry")
        throw new Error(
          `This app's settings file ${file} already has a Baoboo entry that Baoboo did not add. Remove that entry from the file, then run this again.`,
        );
      if (other === "closed")
        throw new Error(
          `${file} writes its tool list in one piece, so Baoboo left it as it is. Give each tool its own [mcp_servers.name] section, then run this again.`,
        );
      const at = findBlock(text);
      const next = at
        ? text.slice(0, at[0]) + block + (text.slice(at[1] + END.length) || "\n")
        : text + (text ? "\n" : "") + block + "\n";
      if (next === text) return { next: undefined, result: { created: false, changed: false } };
      if (tomlDefines(next, keyFull) !== "entry")
        throw new Error(
          `Baoboo can't add its entry to ${file} as it is now, so it left the file alone. Look for a quote or bracket that was never closed, then run this again.`,
        );
      wrote = next;
      const b = backup(target);
      return {
        next,
        result: { backup: b, created: !nowExisted, changed: true, replaced: !!around },
      };
    }
    const obj = parseJsonText(file, current, t.format === "jsonc");
    const map = child(obj, t.key, true)!;
    if (JSON.stringify(map[name]) === JSON.stringify(entry))
      return { next: undefined, result: { created: false, changed: false } };
    const replaced = map[name] !== undefined;
    map[name] = entry;
    const b = backup(target);
    return {
      next: current?.trim()
        ? setMember(current, [...t.key, name], entry)
        : bomOf(current ?? "") + JSON.stringify(obj, null, 2) + "\n",
      result: { backup: b, created: !nowExisted, changed: true, replaced },
    };
  });
  return done(r);
}

const relocationMustExistFor = (t: ConfigTarget): boolean => relocationMustExist(t.host);

export function removeEntry(t: ConfigTarget, o: Where & { name?: string } = {}): WriteResult {
  const name = o.name ?? SERVER_NAME;
  const location = locate(t, o);
  const file = location.file;
  let wrote: string | undefined;
  const done = (r: Omit<WriteResult, "location" | "verified" | "path">): WriteResult => ({
    path: file,
    location,
    ...r,
    verified:
      readEntryAt(t, file, name) === undefined &&
      (wrote === undefined || fs.readFileSync(file, "utf8") === wrote),
  });
  if (!fs.existsSync(file)) {
    if (driveAway(file)) throw new Error("the drive it is on is not connected");
    return done({ created: false, changed: false });
  }
  const unchanged: Update<Omit<WriteResult, "location" | "verified" | "path">> = {
    next: undefined,
    result: { created: false, changed: false },
  };
  const target = linkTarget(file);
  const r = updateFile<Omit<WriteResult, "location" | "verified" | "path">>(target, (current) => {
    if (current === undefined) return unchanged;
    if (t.format === "toml-block") {
      const next = stripBlock(current);
      if (next === current) return unchanged;
      wrote = next;
      const b = backup(target);
      return {
        next,
        result: { backup: b, created: false, changed: true },
      };
    }
    const obj = parseJsonText(file, current, t.format === "jsonc");
    const map = child(obj, t.key, false);
    if (!map || !(name in map)) return unchanged;
    const b = backup(target);
    return {
      next: withoutEntry(target, current, t.key, name),
      result: { backup: b, created: false, changed: true },
    };
  });
  return done(r);
}

const TRANSLOCATED = /\/AppTranslocation\/[^/]+\/[^/]+\/[^/]+\.app(\/|$)/;
const IN_APP = /\/[^/]+\.app(\/|$)/;

export interface VolumeProbe {
  imageMounts(): string[] | undefined;
  imageMountsAsync(): Promise<string[] | undefined>;
  deviceOf(p: string): number | undefined;
  homeDevice(): number | undefined;
}

const unxmlText = (t: string): string =>
  t
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

export function imageMountsOf(plist: string): string[] {
  return [...plist.matchAll(/<key>mount-point<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) =>
    unxmlText(m[1]!),
  );
}

const HDIUTIL = "/usr/bin/hdiutil";
const HDIUTIL_ARGS = ["info", "-plist"];
const HDIUTIL_TIMEOUT_MS = 10_000;

const statDev = (p: string): number | undefined => {
  try {
    return fs.statSync(p).dev;
  } catch {
    return undefined;
  }
};

export const realVolumeProbe: VolumeProbe = {
  imageMounts() {
    if (process.platform !== "darwin") return [];
    try {
      return imageMountsOf(
        execFileSync(HDIUTIL, HDIUTIL_ARGS, {
          encoding: "utf8",
          timeout: HDIUTIL_TIMEOUT_MS,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
    } catch {
      return undefined;
    }
  },
  imageMountsAsync() {
    if (process.platform !== "darwin") return Promise.resolve([]);
    return new Promise((resolve) => {
      execFile(
        HDIUTIL,
        HDIUTIL_ARGS,
        { encoding: "utf8", timeout: HDIUTIL_TIMEOUT_MS },
        (err, out) => resolve(err ? undefined : imageMountsOf(String(out))),
      );
    });
  },
  deviceOf: statDev,
  homeDevice: () => statDev(userHome()),
};

let volumes: VolumeProbe = realVolumeProbe;
export function useVolumeProbe(v: VolumeProbe | undefined): void {
  volumes = v ?? realVolumeProbe;
}

let readAhead: { mounts: string[] | undefined } | undefined;

const under = (p: string, dir: string): boolean =>
  p === dir || p.startsWith(dir.endsWith("/") ? dir : dir + "/");

const realOf = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

type Place = "disk_image" | "translocated" | "unknown" | undefined;

function needsList(p: string, v: VolumeProbe): boolean {
  if (!p || !path.isAbsolute(p)) return false;
  const r = realOf(p);
  if (TRANSLOCATED.test(p) || TRANSLOCATED.test(r) || !IN_APP.test(r)) return false;
  const dev = v.deviceOf(r);
  const home = v.homeDevice();
  return !(dev !== undefined && home !== undefined && dev === home);
}

function placeOf(p: string, v: VolumeProbe, mounts: () => string[] | undefined): Place {
  if (!p || !path.isAbsolute(p)) return undefined;
  const r = realOf(p);
  if (TRANSLOCATED.test(p) || TRANSLOCATED.test(r)) return "translocated";
  if (!needsList(p, v)) return undefined;
  const list = mounts();
  if (!list) return "unknown";
  const dev = v.deviceOf(r);
  for (const m of list) {
    if (under(r, m) || under(p, m)) return "disk_image";
    if (dev !== undefined && v.deviceOf(m) === dev) return "disk_image";
  }
  return undefined;
}

const listOnce = (v: VolumeProbe): (() => string[] | undefined) => {
  let got: { mounts: string[] | undefined } | undefined;
  return () => (got ??= readAhead ?? { mounts: v.imageMounts() }).mounts;
};

export function diskImagePlace(p: string, v: VolumeProbe = volumes): Place {
  return placeOf(p, v, listOnce(v));
}

export function diskImageRefusal(
  paths: Array<string | undefined>,
  what: string,
  v: VolumeProbe = volumes,
): string | undefined {
  const mounts = listOnce(v);
  const places = paths.map((p) => (p ? placeOf(p, v, mounts) : undefined));
  if (places.some((x) => x === "disk_image" || x === "translocated"))
    return `Baoboo is running from the downloaded disk image, so ${what}: that copy goes away when the disk image is closed. Open heybaoboo.com on your Mac, follow the Mac install steps, then try again.`;
  if (places.includes("unknown"))
    return `Baoboo could not check whether it is running from a downloaded disk image, so ${what}. Make sure Baoboo is in your Applications folder, open it from there, and try again.`;
  return undefined;
}

export function diskListReady(paths: Array<string | undefined>, v: VolumeProbe = volumes): boolean {
  return !!readAhead || !paths.some((p) => !!p && needsList(p, v));
}

export async function withDiskList<T>(
  paths: Array<string | undefined>,
  fn: () => T,
  v: VolumeProbe = volumes,
): Promise<Awaited<T>> {
  if (!paths.some((p) => !!p && needsList(p, v))) return (await fn()) as Awaited<T>;
  const ahead = { mounts: await v.imageMountsAsync() };
  const before = readAhead;
  readAhead = ahead;
  try {
    return fn() as Awaited<T>;
  } finally {
    readAhead = before;
  }
}

const entryProgram = (entry: Record<string, unknown>): Array<string | undefined> => {
  const args = Array.isArray(entry.args) ? entry.args : [];
  const word = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
  return [word(entry.command), word(args[0])];
};

export interface BaobooCommand {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export function baobooCommand(o: {
  ai?: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  argv1?: string;
  command?: string;
}): BaobooCommand {
  const env = o.env ?? process.env;
  const argv1 = o.argv1 ?? process.argv[1];
  let command: string;
  let pre: string[] = [];
  if (o.command) command = o.command;
  else if (env.BAOBOO_BIN) command = env.BAOBOO_BIN;
  else if (env.BAOBOO_ENTRY) {
    command = process.execPath;
    pre = [selfEntry(env, argv1) ?? env.BAOBOO_ENTRY];
  } else if (argv1 && /baoboo(\.mjs)?$/.test(argv1)) {
    command = process.execPath;
    pre = [argv1];
  } else command = "baoboo";
  return {
    command,
    args: [...pre, "mcp", ...((o.ai ?? o.agent) ? ["--ai", (o.ai ?? o.agent)!] : [])],
    env: env.BAOBOO_HOME ? { BAOBOO_HOME: env.BAOBOO_HOME } : {},
  };
}

export type Mode = "stdio" | "remote";

export interface Plan {
  app: AppPreset;
  mode: Mode;
  entry?: Record<string, unknown>;
  printable: string;
}

export function plan(
  app: AppPreset,
  o: { mode: Mode; cmd: BaobooCommand; url?: string; token?: string; hostFile?: string },
): Plan {
  const t = app.config;
  if (o.hostFile && o.mode === "stdio") {
    const cmd = { ...o.cmd, env: { ...o.cmd.env, [HOST_FILE_ENV]: o.hostFile } };
    o = { ...o, cmd: { ...cmd, env: { ...cmd.env, [ENTRY_ID_ENV]: entryLaunchId(cmd) } } };
  }
  if (o.mode === "stdio") {
    const fromImage = diskImageRefusal(
      [o.cmd.command, o.cmd.args[0]],
      "no Baoboo tools entry was made",
    );
    if (fromImage) throw new Error(fromImage);
  }
  const stdioEntry = t?.stdio?.(o.cmd) ?? {
    command: o.cmd.command,
    args: o.cmd.args,
    ...(Object.keys(o.cmd.env).length ? { env: o.cmd.env } : {}),
  };
  const remoteEntry = (): Record<string, unknown> => {
    if (!o.url || !o.token)
      throw new Error(
        "Remote app connections are unavailable in this release. For the local choices, run:\n  baoboo connect --list",
      );
    return (
      t?.remote?.({ url: o.url, token: o.token }) ?? {
        url: o.url,
        headers: { Authorization: `Bearer ${o.token}` },
      }
    );
  };
  if (o.mode === "stdio" && t && !t.stdio)
    throw new Error(
      `${app.title} can't be connected on this computer in this release. To see the apps that can, run:\n  baoboo connect --list`,
    );
  const entry = o.mode === "remote" ? remoteEntry() : stdioEntry;
  return {
    app,
    mode: o.mode,
    entry: t ? entry : undefined,
    printable: JSON.stringify({ mcpServers: { [SERVER_NAME]: entry } }, null, 2),
  };
}
