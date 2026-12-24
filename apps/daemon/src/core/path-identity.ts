// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  cleanDownloadTemp,
  createDownloadTemp,
  DownloadCollision,
  NoHardLinks,
  publishDownloadTemp,
  type DownloadNames,
} from "./download-namespace.js";
import {
  aiFolderName,
  CLI_HOMES_FOLDER,
  conversationFolderName,
  DOWNLOADS_FOLDER,
} from "./host-paths.js";
import { attributedIdents } from "./workspace-owners.js";

export interface Ident {
  dev: bigint;
  ino: bigint;
}
const identOf = (st: fs.BigIntStats): Ident => ({ dev: st.dev, ino: st.ino });
export const sameIdent = (a: Ident | undefined, b: Ident | undefined): boolean =>
  a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino;
export const foldName = (n: string): string =>
  n.normalize("NFKC").toUpperCase().toLowerCase().normalize("NFC");

export interface WalkStep {
  path: string;
  name: string;
  st: fs.BigIntStats;
}
export interface Walk {
  path: string;
  chain: WalkStep[];
  missing: string[];
}

export class PathRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PathRefused";
  }
}

const LINK = (p: string): string => {
  let real: string | undefined;
  try {
    real = fs.realpathSync(p);
  } catch {
  }
  return `a symbolic link is on the way (${p}), so Baoboo cannot tell whether it is outside this AI's folders; use the real path instead${real && real !== p ? ` (${real})` : ""}`;
};
const HARD_LINK =
  "this file has more than one hard link, so Baoboo cannot tell whether it is outside this AI's folders; send a copy of it instead";

const MAX_LINKS = 32;

export function walkPath(p: string): Walk | string {
  if (typeof p !== "string" || p.length === 0 || p.includes("\0")) return "not a usable path";
  const pending = path.resolve(p).split(path.sep).filter(Boolean);
  let chain: WalkStep[] = [];
  let root: fs.BigIntStats;
  try {
    root = fs.lstatSync("/", { bigint: true });
  } catch {
    return "the file system root cannot be read";
  }
  const top: WalkStep = { path: "/", name: "", st: root };
  const cur = (): string => (chain.length === 0 ? "/" : chain[chain.length - 1]!.path);
  let links = 0;
  while (pending.length > 0) {
    const name = pending.shift()!;
    if (name === ".") continue;
    if (name === "..") {
      chain.pop();
      continue;
    }
    const next = path.join(cur(), name);
    let st: fs.BigIntStats;
    try {
      st = fs.lstatSync(next, { bigint: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return `it cannot be checked: ${next}`;
      const missing = [name, ...pending];
      if (missing.some((m) => m === "." || m === "..")) return "not a usable path";
      return { path: path.join(cur(), ...missing), chain: [top, ...chain], missing };
    }
    if (st.isSymbolicLink()) {
      if (st.uid !== 0n) return LINK(next);
      if (++links > MAX_LINKS) return `too many links: ${next}`;
      let target: string;
      try {
        target = fs.readlinkSync(next);
      } catch {
        return `it cannot be checked: ${next}`;
      }
      if (path.isAbsolute(target)) chain = [];
      pending.unshift(...target.split(path.sep).filter(Boolean));
      continue;
    }
    if (pending.length > 0 && !st.isDirectory()) return `not a folder: ${next}`;
    chain.push({ path: next, name, st });
  }
  return { path: cur(), chain: [top, ...chain], missing: [] };
}

export function assertNoLinkOnTheWay(p: string, what: string): void {
  const w = walkPath(p);
  if (typeof w === "string") throw new PathRefused(`Baoboo did not change ${what}: ${w}`);
}


const DARWIN_O_NOFOLLOW_ANY = 0x20000000;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;
const DARWIN_O_SEARCH = 0x40000000 | O_DIRECTORY;
const SEARCH_ONLY: number | undefined = process.platform === "darwin" ? DARWIN_O_SEARCH : undefined;

export function openNoLinks(abs: string, flags: number, mode?: number): number {
  if (!path.isAbsolute(abs) || abs.split(path.sep).includes(".."))
    throw new PathRefused("not a usable path");
  if (process.platform === "darwin") return fs.openSync(abs, flags | DARWIN_O_NOFOLLOW_ANY, mode);
  if (process.platform === "linux") return openNoLinksLinux(abs, flags, mode);
  return fs.openSync(abs, flags | O_NOFOLLOW, mode);
}

export const NO_PROC = "this system has no /proc, which Baoboo needs to open files safely";

function openNoLinksLinux(abs: string, flags: number, mode?: number): number {
  const parts = abs.split("/").filter(Boolean);
  if (parts.length === 0) return fs.openSync("/", flags, mode);
  if (!fs.existsSync("/proc/self/fd")) throw new PathRefused(NO_PROC);
  let dir = fs.openSync("/", fs.constants.O_RDONLY | O_DIRECTORY);
  try {
    for (const part of parts.slice(0, -1)) {
      const next = fs.openSync(
        `/proc/self/fd/${dir}/${part}`,
        fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW,
      );
      fs.closeSync(dir);
      dir = next;
    }
    return fs.openSync(`/proc/self/fd/${dir}/${parts[parts.length - 1]}`, flags | O_NOFOLLOW, mode);
  } finally {
    fs.closeSync(dir);
  }
}

const isLinkError = (e: unknown): boolean => {
  const c = (e as NodeJS.ErrnoException).code;
  return c === "ELOOP" || c === "EMLINK" || c === "ENOTDIR";
};

function openFolder(dir: string): number {
  const open = (flags: number): number => {
    try {
      return openNoLinks(dir, flags);
    } catch (e) {
      if (e instanceof PathRefused) throw e;
      if (isLinkError(e)) throw new PathRefused(LINK(dir));
      if ((e as NodeJS.ErrnoException).code === "EACCES" && flags !== SEARCH_ONLY) throw e;
      throw new PathRefused(`it cannot be checked: ${dir}`);
    }
  };
  try {
    return open(fs.constants.O_RDONLY | O_DIRECTORY);
  } catch (e) {
    if (e instanceof PathRefused || SEARCH_ONLY === undefined)
      throw e instanceof PathRefused ? e : new PathRefused(`it cannot be checked: ${dir}`);
    return open(SEARCH_ONLY);
  }
}

function folderStat(dir: string): fs.BigIntStats {
  const fd = openFolder(dir);
  try {
    return fs.fstatSync(fd, { bigint: true });
  } finally {
    fs.closeSync(fd);
  }
}


export const heldChainHooks: { afterHold?: (dir: string) => void } = {};

interface FolderMark {
  dev: bigint;
  ino: bigint;
  ctimeNs: bigint;
}
const markOf = (st: fs.BigIntStats): FolderMark => ({
  dev: st.dev,
  ino: st.ino,
  ctimeNs: st.ctimeNs,
});

const FENCE_TRIES = 5;
const FENCE_BROKE = (dir: string): string =>
  `a folder on the way changed while Baoboo was using it: ${dir}. Try again when nothing is moving files there`;

export class HeldChain {
  private open = true;
  private constructor(
    readonly dir: string,
    readonly steps: WalkStep[],
    private readonly fds: number[],
    private readonly marks: FolderMark[],
  ) {}

  static hold(dir: string): HeldChain {
    for (let i = 0; ; i++) {
      const c = HeldChain.tryHold(dir);
      if (c !== undefined) return c;
      if (i + 1 >= FENCE_TRIES) throw new PathRefused(FENCE_BROKE(dir));
    }
  }

  private static tryHold(dir: string): HeldChain | undefined {
    const parts = dir.split(path.sep).filter(Boolean);
    const fds: number[] = [];
    const steps: WalkStep[] = [];
    try {
      fds.push(openFolder("/"));
      let cur = "/";
      for (const name of parts) {
        cur = path.join(cur, name);
        fds.push(
          process.platform === "linux"
            ? openBelow(fds[fds.length - 1]!, name, cur)
            : openFolder(cur),
        );
      }
      const marks = fds.map((fd) => markOf(fs.fstatSync(fd, { bigint: true })));
      cur = "/";
      steps.push({ path: "/", name: "", st: fs.fstatSync(fds[0]!, { bigint: true }) });
      for (let i = 0; i < parts.length; i++) {
        cur = path.join(cur, parts[i]!);
        steps.push({ path: cur, name: parts[i]!, st: fs.fstatSync(fds[i + 1]!, { bigint: true }) });
      }
      const c = new HeldChain(dir, steps, fds, marks);
      if (process.platform !== "linux") {
        for (const s of steps.slice(1)) {
          let now: fs.BigIntStats;
          try {
            now = fs.lstatSync(s.path, { bigint: true });
          } catch {
            c.close();
            return undefined;
          }
          if (now.dev !== s.st.dev || now.ino !== s.st.ino) {
            c.close();
            return undefined;
          }
        }
        if (!c.holds()) {
          c.close();
          return undefined;
        }
      }
      return c;
    } catch (e) {
      for (const fd of fds.splice(0)) closeQuietly(fd);
      throw e;
    }
  }

  holds(): boolean {
    if (!this.open) return false;
    return this.fds.every((fd, i) => {
      const m = this.marks[i]!;
      const st = fs.fstatSync(fd, { bigint: true });
      if (st.dev !== m.dev || st.ino !== m.ino) return false;
      return i === this.fds.length - 1 || st.ctimeNs === m.ctimeNs;
    });
  }

  get lastFd(): number {
    return this.fds[this.fds.length - 1]!;
  }

  openIn(name: string, flags: number, mode?: number): number | undefined {
    heldChainHooks.afterHold?.(this.dir);
    if (process.platform === "linux")
      return fs.openSync(`/proc/self/fd/${this.lastFd}/${name}`, flags | O_NOFOLLOW, mode);
    const fd = openNoLinks(path.join(this.dir, name), flags, mode);
    if (this.holds()) return fd;
    fs.closeSync(fd);
    return undefined;
  }

  unlinkIfSame(name: string, fd: number): void {
    try {
      const p =
        process.platform === "linux"
          ? `/proc/self/fd/${this.lastFd}/${name}`
          : path.join(this.dir, name);
      const mine = fs.fstatSync(fd, { bigint: true });
      const now = fs.lstatSync(p, { bigint: true });
      if (now.dev === mine.dev && now.ino === mine.ino) fs.unlinkSync(p);
    } catch {
    }
  }

  private entryPath(name: string): string {
    return process.platform === "linux"
      ? `/proc/self/fd/${this.lastFd}/${name}`
      : path.join(this.dir, name);
  }

  entryIs(name: string, fd: number): boolean {
    try {
      const mine = fs.fstatSync(fd, { bigint: true });
      const now = fs.lstatSync(this.entryPath(name), { bigint: true });
      return now.dev === mine.dev && now.ino === mine.ino && now.isFile();
    } catch {
      return false;
    }
  }

  removeOwnedEntry(name: string, fd: number): "gone" | "kept" {
    const p = this.entryPath(name);
    try {
      const mine = fs.fstatSync(fd, { bigint: true });
      const same = (): boolean => {
        const now = fs.lstatSync(p, { bigint: true, throwIfNoEntry: false });
        return now !== undefined && now.dev === mine.dev && now.ino === mine.ino;
      };
      if (!same()) return "gone";
      try {
        fs.unlinkSync(p);
      } catch {
      }
      return same() ? "kept" : "gone";
    } catch {
      return "kept";
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    for (const fd of this.fds) closeQuietly(fd);
  }
}

function openBelow(dir: number, name: string, shown: string): number {
  try {
    return fs.openSync(
      `/proc/self/fd/${dir}/${name}`,
      fs.constants.O_RDONLY | O_DIRECTORY | O_NOFOLLOW,
    );
  } catch (e) {
    if (isLinkError(e)) throw new PathRefused(LINK(shown));
    if (!fs.existsSync("/proc/self/fd")) throw new PathRefused(NO_PROC);
    throw new PathRefused(`it cannot be checked: ${shown}`);
  }
}

function withFileInChain<T>(
  dir: string,
  name: string,
  flags: number,
  mode: number | undefined,
  use: (chain: HeldChain, fd: number) => T,
): T {
  for (let i = 0; i < FENCE_TRIES; i++) {
    const chain = HeldChain.hold(dir);
    try {
      const fd = chain.openIn(name, flags, mode);
      if (fd === undefined) continue;
      return use(chain, fd);
    } finally {
      chain.close();
    }
  }
  throw new PathRefused(FENCE_BROKE(dir));
}

function folderChain(dir: string): WalkStep[] {
  const c = HeldChain.hold(dir);
  try {
    return c.steps;
  } finally {
    c.close();
  }
}

function descriptorWalk(p: string): Walk {
  const w = walkPath(p);
  if (typeof w === "string") throw new PathRefused(w);
  if (w.missing.length > 0) {
    const parent = path.join(w.path, ...w.missing.map(() => ".."));
    return { path: w.path, chain: folderChain(path.normalize(parent)), missing: w.missing };
  }
  if (w.path === "/") return { path: "/", chain: folderChain("/"), missing: [] };
  try {
    return withFileInChain(
      path.dirname(w.path),
      path.basename(w.path),
      fs.constants.O_RDONLY | O_NONBLOCK,
      undefined,
      (chain, fd) => {
        try {
          const chainSteps = [...chain.steps];
          chainSteps.push({
            path: w.path,
            name: path.basename(w.path),
            st: fs.fstatSync(fd, { bigint: true }),
          });
          return { path: w.path, chain: chainSteps, missing: [] };
        } finally {
          fs.closeSync(fd);
        }
      },
    );
  } catch (e) {
    if (e instanceof PathRefused) throw e;
    if (isLinkError(e)) throw new PathRefused(LINK(w.path));
    throw new PathRefused(`it cannot be checked: ${w.path}`);
  }
}


export interface Anchor {
  id: Ident;
  tail: string[];
  real?: string;
}
export function trustedAnchor(p: string): Anchor | undefined {
  let cur = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const st = fs.statSync(cur, { bigint: true });
      return st.isDirectory() ? { id: identOf(st), tail: tail.reverse() } : undefined;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
      try {
        fs.lstatSync(cur);
        return undefined;
      } catch {
      }
    }
    const parent = path.dirname(cur);
    if (parent === cur) return undefined;
    tail.push(path.basename(cur));
    cur = parent;
  }
}

export function canonicalSpelling(p: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "darwin") return p;
  let s = p.normalize("NFC").toLowerCase();
  const data = "/system/volumes/data";
  if (s === data) s = "/";
  else if (s.startsWith(`${data}/`)) s = s.slice(data.length);
  return s;
}

export const samePath = (a: string, b: string): boolean =>
  canonicalSpelling(a) === canonicalSpelling(b);

export const sameEntryName = (
  a: string,
  b: string,
  platform: NodeJS.Platform = process.platform,
): boolean => (platform === "darwin" ? a.normalize("NFC") === b.normalize("NFC") : a === b);

export function namesBelow(
  w: Walk,
  a: Anchor,
): Array<{ name: string; st?: fs.BigIntStats }> | undefined {
  const k = w.chain.findIndex(
    (s) => sameIdent(identOf(s.st), a.id) && (a.real === undefined || samePath(s.path, a.real)),
  );
  if (k < 0) return undefined;
  const all: Array<{ name: string; st?: fs.BigIntStats }> = [
    ...w.chain.slice(k + 1).map((s) => ({ name: s.name, st: s.st })),
    ...w.missing.map((name) => ({ name })),
  ];
  if (a.tail.length === 0) return all;
  if (all.length < a.tail.length) return undefined;
  if (
    !a.tail.every((t, n) => {
      const e = all[n]!;
      return sameEntryName(t, e.name) && (e.st === undefined || e.st.isDirectory());
    })
  )
    return undefined;
  return all.slice(a.tail.length);
}

export function trustedIdent(p: string): Ident | undefined {
  try {
    const st = fs.statSync(p, { bigint: true });
    return st.isDirectory() ? identOf(st) : undefined;
  } catch {
    return undefined;
  }
}

export interface AreaIdentityInput {
  workspacesDir: string;
  handle: string;
  soleAi?: boolean;
  knowsConversation?: (conversationId: string) => boolean;
  actorId?: string;
  pins?: AreaPins;
  alsoPins?: AreaPins;
}

export interface AreaPins {
  root: Anchor | undefined;
  parentOfRoot: Ident | undefined;
  legacyHomes: Ident | undefined;
  own: Ident | undefined;
  ownHomes: Ident | undefined;
  legacy?: { kind: "absent" } | { kind: "known"; own: string[] };
}

interface AreaAnchors {
  root: Anchor | undefined;
  parentOfRoot: Ident | undefined;
  legacyHomes: Ident | undefined;
  own: () => Ident | undefined;
  ownHomes: () => Ident | undefined;
  attributed: () => { kind: "absent" } | { kind: "known"; own: Set<string> };
}

const realOrUndefined = (p: string): string | undefined => {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
};

function liveAnchors(i: AreaIdentityInput): AreaAnchors {
  const rootPath = path.resolve(i.workspacesDir);
  const ownName = aiFolderName(i.handle);
  const root = trustedAnchor(rootPath);
  const own = (): Ident | undefined =>
    root && root.tail.length === 0 && ownName !== undefined
      ? trustedIdent(path.join(rootPath, ownName))
      : undefined;
  return {
    root,
    parentOfRoot: trustedIdent(path.dirname(rootPath)),
    legacyHomes: trustedIdent(path.join(path.dirname(rootPath), "CliHomes")),
    own,
    ownHomes: () =>
      own() !== undefined && ownName !== undefined
        ? trustedIdent(path.join(rootPath, ownName, CLI_HOMES_FOLDER))
        : undefined,
    attributed: () => {
      const real = realOrUndefined(rootPath);
      return real === undefined
        ? { kind: "known" as const, own: new Set<string>() }
        : attributedIdents(real, i.actorId);
    },
  };
}

export function pinArea(i: AreaIdentityInput): AreaPins {
  const live = liveAnchors(i);
  let root = live.root;
  if (root !== undefined) {
    let at = path.resolve(i.workspacesDir);
    for (let n = 0; n < root.tail.length; n++) at = path.dirname(at);
    const real = realOrUndefined(at);
    root =
      real !== undefined && sameIdent(trustedIdent(real), root.id) ? { ...root, real } : undefined;
  }
  const att = root?.real === undefined ? undefined : attributedIdents(root.real, i.actorId);
  return {
    root,
    parentOfRoot: live.parentOfRoot,
    legacyHomes: live.legacyHomes,
    own: live.own(),
    ownHomes: live.ownHomes(),
    ...(att === undefined
      ? {}
      : { legacy: att.kind === "absent" ? att : { kind: "known" as const, own: [...att.own] } }),
  };
}

function pinnedAnchors(p: AreaPins, live: AreaAnchors): AreaAnchors {
  const sameRoot = (): boolean =>
    p.root !== undefined &&
    live.root !== undefined &&
    p.root.tail.length === 0 &&
    live.root.tail.length === 0 &&
    sameIdent(p.root.id, live.root.id);
  const root = p.root && p.root.tail.length === 0 ? { id: p.root.id, tail: [] } : p.root;
  return {
    root,
    parentOfRoot: p.parentOfRoot,
    legacyHomes: p.legacyHomes,
    own: () => p.own ?? (sameRoot() ? live.own() : undefined),
    ownHomes: () => p.ownHomes ?? (sameRoot() ? live.ownHomes() : undefined),
    attributed: () =>
      p.legacy === undefined
        ? { kind: "known" as const, own: new Set<string>() }
        : p.legacy.kind === "absent"
          ? { kind: "absent" as const }
          : { kind: "known" as const, own: new Set(p.legacy.own) },
  };
}

export type AreaJudgement =
  { verdict: "own" | "outside"; walk: Walk } | { verdict: "refused"; why: string };

function judgeWalk(i: AreaIdentityInput, w: Walk): AreaJudgement {
  const first = judgePinned(i, w, i.pins);
  if (i.alsoPins === undefined || first.verdict === "refused") return first;
  const second = judgePinned(i, w, i.alsoPins);
  if (second.verdict === "refused" || second.verdict === first.verdict) return second;
  return { verdict: "refused", why: AREA_CHANGED };
}
const AREA_CHANGED =
  "this AI's work folder changed while it was working, so this place cannot be checked; try again in a new message";
function judgePinned(i: AreaIdentityInput, w: Walk, pins: AreaPins | undefined): AreaJudgement {
  const live = liveAnchors(i);
  const now = judgeWith(i, w, live);
  if (pins === undefined || now.verdict === "refused") return now;
  const then = judgeWith(i, w, pinnedAnchors(pins, live));
  if (then.verdict === "refused") return then;
  if (then.verdict === now.verdict) return now;
  return { verdict: "refused", why: AREA_CHANGED };
}

function judgeWith(i: AreaIdentityInput, w: Walk, an: AreaAnchors): AreaJudgement {
  const refused = (why: string): AreaJudgement => ({ verdict: "refused", why });
  const last = w.chain[w.chain.length - 1]!;
  if (w.missing.length === 0 && !last.st.isDirectory()) {
    if (!last.st.isFile()) return refused(`it is not a regular file or folder: ${w.path}`);
    if (last.st.nlink > 1n) return refused(HARD_LINK);
  }
  const rootPath = path.resolve(i.workspacesDir);
  const { parentOfRoot, legacyHomes } = an;
  const ownName = aiFolderName(i.handle);
  const HOMES = "this is a sign-in folder of an AI's tools, which is outside what an AI may use";
  if (w.chain.some((s) => sameIdent(identOf(s.st), legacyHomes))) return refused(HOMES);
  if (
    w.missing.length > 0 &&
    sameIdent(identOf(last.st), parentOfRoot) &&
    foldName(w.missing[0]!) === "clihomes"
  )
    return refused(HOMES);
  const rootAnchor = an.root;
  if (rootAnchor === undefined)
    return refused(
      "this AI's work folder cannot be found, so nothing outside or inside it can be checked",
    );
  const below = namesBelow(w, rootAnchor);
  if (below === undefined) return { verdict: "outside", walk: w };
  const OTHER =
    "this is outside this AI's own folder (it is the shared work folder or another AI's folder)";
  const first = below[0];
  if (first === undefined) return refused(OTHER);
  if (ownName === undefined) return refused("this AI's work folder cannot be determined");
  const own = rootAnchor.tail.length === 0 ? an.own() : undefined;
  const isOwn = first.st ? sameIdent(identOf(first.st), own) : first.name === ownName;
  if (isOwn) {
    const second = below[1];
    if (second !== undefined) {
      const ownHomes = own && an.ownHomes();
      const isHomes =
        foldName(second.name) === CLI_HOMES_FOLDER ||
        (second.st !== undefined && sameIdent(identOf(second.st), ownHomes));
      if (isHomes) return refused(HOMES);
    }
    return { verdict: "own", walk: w };
  }
  if (rootAnchor.tail.length === 0) {
    const att = an.attributed();
    if (att.kind === "known") {
      if (first.st?.isDirectory() && att.own.has(`${first.st.dev}:${first.st.ino}`))
        return { verdict: "own", walk: w };
      return refused(OTHER);
    }
  }
  if (i.soleAi === true && first.st?.isDirectory() && i.knowsConversation) {
    const name = onDiskName(rootPath, identOf(first.st));
    if (
      name !== undefined &&
      conversationFolderName(name) !== undefined &&
      foldName(name) !== DOWNLOADS_FOLDER &&
      i.knowsConversation(name)
    )
      return { verdict: "own", walk: w };
  }
  return refused(OTHER);
}

export function judgeArea(i: AreaIdentityInput, p: string): AreaJudgement {
  let w: Walk;
  try {
    w = descriptorWalk(p);
  } catch (e) {
    if (e instanceof PathRefused) return { verdict: "refused", why: e.message };
    throw e;
  }
  return judgeWalk(i, w);
}

function onDiskName(rootPath: string, id: Ident): string | undefined {
  let names: string[];
  try {
    names = fs.readdirSync(rootPath);
  } catch {
    return undefined;
  }
  for (const n of names) {
    try {
      if (sameIdent(identOf(fs.lstatSync(path.join(rootPath, n), { bigint: true })), id)) return n;
    } catch {
    }
  }
  return undefined;
}

export interface PinnedRoot {
  readonly path: string;
  readonly anchor: Anchor | undefined;
}
export type RootSpec = string | PinnedRoot;

export function pinRoots(roots: readonly RootSpec[]): PinnedRoot[] {
  return roots.map((r) => {
    if (typeof r !== "string") return r;
    const a = trustedAnchor(r);
    if (a === undefined) return { path: r, anchor: undefined };
    let at = path.resolve(r);
    for (let n = 0; n < a.tail.length; n++) at = path.dirname(at);
    let real: string;
    try {
      real = fs.realpathSync(at);
    } catch {
      return { path: r, anchor: undefined };
    }
    return sameIdent(trustedIdent(real), a.id)
      ? { path: r, anchor: { ...a, real } }
      : { path: r, anchor: undefined };
  });
}

export function pinsHold(roots: readonly PinnedRoot[]): PinnedRoot | undefined {
  return roots.find((r) => {
    const a = r.anchor;
    if (a === undefined || a.real === undefined) return true;
    let at = path.resolve(r.path);
    for (let n = 0; n < a.tail.length; n++) at = path.dirname(at);
    const real = realOrUndefined(at);
    return real === undefined || !samePath(real, a.real) || !sameIdent(trustedIdent(real), a.id);
  });
}

export interface StoredPin {
  path: string;
  real: string;
  dev: string;
  ino: string;
  tail: string[];
}
export const storePin = (r: PinnedRoot): StoredPin | undefined =>
  r.anchor?.real === undefined
    ? undefined
    : {
        path: r.path,
        real: r.anchor.real,
        dev: r.anchor.id.dev.toString(),
        ino: r.anchor.id.ino.toString(),
        tail: [...r.anchor.tail],
      };
export function loadPin(v: unknown): PinnedRoot | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (
    typeof o.path !== "string" ||
    typeof o.real !== "string" ||
    typeof o.dev !== "string" ||
    typeof o.ino !== "string" ||
    !/^\d+$/.test(o.dev) ||
    !/^\d+$/.test(o.ino) ||
    !Array.isArray(o.tail) ||
    !o.tail.every((t) => typeof t === "string")
  )
    return undefined;
  return {
    path: o.path,
    anchor: {
      id: { dev: BigInt(o.dev), ino: BigInt(o.ino) },
      tail: o.tail as string[],
      real: o.real,
    },
  };
}

const storeIdent = (i: Ident | undefined): { dev: string; ino: string } | null =>
  i === undefined ? null : { dev: i.dev.toString(), ino: i.ino.toString() };
function loadIdent(v: unknown): Ident | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const o = v as Record<string, unknown>;
  return typeof o.dev === "string" &&
    typeof o.ino === "string" &&
    /^\d+$/.test(o.dev) &&
    /^\d+$/.test(o.ino)
    ? { dev: BigInt(o.dev), ino: BigInt(o.ino) }
    : undefined;
}
export const storeAreaPins = (p: AreaPins): string =>
  JSON.stringify({
    root:
      p.root?.real === undefined
        ? null
        : { real: p.root.real, tail: p.root.tail, ...storeIdent(p.root.id) },
    parentOfRoot: storeIdent(p.parentOfRoot),
    legacyHomes: storeIdent(p.legacyHomes),
    own: storeIdent(p.own),
    ownHomes: storeIdent(p.ownHomes),
    ...(p.legacy === undefined ? {} : { legacy: p.legacy }),
  });
export function loadAreaPins(raw: string | null | undefined): AreaPins | undefined {
  if (!raw) return undefined;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (typeof o !== "object" || o === null) return undefined;
  const r = o.root as Record<string, unknown> | null;
  let root: Anchor | undefined;
  if (r !== null && r !== undefined) {
    const id = loadIdent(r);
    if (id === undefined || typeof r.real !== "string" || !Array.isArray(r.tail)) return undefined;
    if (!r.tail.every((t) => typeof t === "string")) return undefined;
    root = { id, tail: r.tail as string[], real: r.real };
  }
  return {
    root,
    parentOfRoot: loadIdent(o.parentOfRoot),
    legacyHomes: loadIdent(o.legacyHomes),
    own: loadIdent(o.own),
    ownHomes: loadIdent(o.ownHomes),
    ...loadLegacy(o.legacy),
  };
}
function loadLegacy(v: unknown): Pick<AreaPins, "legacy"> {
  if (typeof v !== "object" || v === null) return {};
  const o = v as Record<string, unknown>;
  if (o.kind === "absent") return { legacy: { kind: "absent" } };
  if (o.kind === "known" && Array.isArray(o.own))
    return {
      legacy: { kind: "known", own: o.own.filter((k): k is string => typeof k === "string") },
    };
  return {};
}

export const rootPath = (r: RootSpec): string => (typeof r === "string" ? r : r.path);

export function insideRoots(w: Walk, roots: readonly RootSpec[]): boolean {
  return roots.some((r) => {
    const a = typeof r === "string" ? trustedAnchor(r) : r.anchor;
    return a !== undefined && namesBelow(w, a) !== undefined;
  });
}

export function plainlyInside(p: string, roots: readonly RootSpec[]): boolean {
  let w: Walk;
  try {
    w = descriptorWalk(p);
  } catch {
    return false;
  }
  const last = w.chain[w.chain.length - 1]!;
  if (w.missing.length === 0 && !last.st.isDirectory() && (!last.st.isFile() || last.st.nlink > 1n))
    return false;
  return insideRoots(w, roots);
}

export interface FileAccess extends AreaIdentityInput {
  fileRoots: readonly RootSpec[];
  requireInside?: readonly PinnedRoot[];
}

const NOT_IN_ROOTS =
  "this is outside the folders this AI may use here (this chat's folder; for the owner's own requests also its other folders). Put the file in this chat's folder and try again";

const NOT_IN_REQUEST =
  "this is outside the folder this request was started in (or that folder has changed since). Choose a file location in the original project. If the folder changed, start a new request";

function decide(a: FileAccess, w: Walk): void {
  const j = judgeWalk(a, w);
  if (j.verdict === "refused") throw new PathRefused(j.why);
  if (!insideRoots(w, a.fileRoots)) throw new PathRefused(NOT_IN_ROOTS);
  if (a.requireInside !== undefined && !insideRoots(w, a.requireInside))
    throw new PathRefused(NOT_IN_REQUEST);
}

export function judgeAccess(a: FileAccess, p: string): Walk {
  const w = descriptorWalk(p);
  decide(a, w);
  return w;
}

export interface VerifiedFile {
  fd: number;
  path: string;
  size: number;
  close(): void;
  chain?: WalkStep[];
}

export function closedByIdentity(f: VerifiedFile, closed: readonly string[]): boolean {
  const chain = f.chain;
  if (!chain || chain.length === 0) return true;
  const target = chain[chain.length - 1]!;
  const comps = (p: string): string[] =>
    path
      .resolve(p)
      .split(path.sep)
      .filter(Boolean)
      .map((c) => c.normalize("NFC"));
  const spelledInside = (file: string, root: string): boolean => {
    const a = comps(file);
    const b = comps(root);
    return b.length <= a.length && b.every((c, n) => c === a[n]);
  };
  return closed.some((c) => {
    let st: fs.BigIntStats | undefined;
    try {
      st = fs.statSync(c, { bigint: true });
    } catch {
      st = undefined;
    }
    if (st?.isDirectory()) {
      const id = identOf(st);
      return chain.some((s) => sameIdent(identOf(s.st), id));
    }
    if (st) return sameIdent(identOf(st), identOf(target.st));
    let real = c;
    try {
      real = fs.realpathSync(c);
    } catch {
    }
    return spelledInside(f.path, c) || spelledInside(f.path, real);
  });
}

export function openVerifiedFile(a: FileAccess, p: string): VerifiedFile {
  const w0 = walkPath(p);
  if (typeof w0 === "string") throw new PathRefused(w0);
  if (w0.missing.length > 0) throw new PathRefused(`no such file: ${p}`);
  try {
    return withFileInChain(
      path.dirname(w0.path),
      path.basename(w0.path),
      fs.constants.O_RDONLY | O_NONBLOCK,
      undefined,
      (held, fd) => {
        try {
          const st = fs.fstatSync(fd, { bigint: true });
          if (!st.isFile()) throw new PathRefused(`it is not a regular file: ${p}`);
          const chain = [...held.steps];
          chain.push({ path: w0.path, name: path.basename(w0.path), st });
          decide(a, { path: w0.path, chain, missing: [] });
          return { fd, path: w0.path, size: Number(st.size), close: () => fs.closeSync(fd), chain };
        } catch (e) {
          fs.closeSync(fd);
          throw e;
        }
      },
    );
  } catch (e) {
    if (e instanceof PathRefused) throw e;
    if (isLinkError(e)) throw new PathRefused(LINK(p));
    throw new PathRefused(`it cannot be opened: ${p}`);
  }
}

export function plainWriteError(e: unknown, target: string): unknown {
  if (e instanceof PathRefused || e instanceof DiskFull || e instanceof ReadOnlyDisk) return e;
  const code = (e as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOSPC" || code === "EDQUOT") return new DiskFull(code);
  if (code === "EROFS") return new ReadOnlyDisk(target);
  if (code === "EACCES" || code === "EPERM")
    return new PathRefused(`it cannot be written: ${target}`);
  return e;
}

export class DiskFull extends Error {
  readonly code: string;
  constructor(code = "ENOSPC") {
    super("the disk is full");
    this.name = "DiskFull";
    this.code = code;
  }
}

export class ReadOnlyDisk extends Error {
  readonly code = "EROFS";
  constructor(readonly path: string) {
    super(`it is on a read-only disk: ${path}`);
    this.name = "ReadOnlyDisk";
  }
}

export class FileExists extends Error {
  constructor(readonly path: string) {
    super(`a file of this name is already there: ${path}`);
  }
}

type FileWriteData = Uint8Array | { fromFile: string; expected?: { size: number; sha256: string } };
type FileWriteResult = {
  path: string;
  size: number;
  sha256: string;
  stagingLeftover?: string;
};

export type PublishIntent = {
  target: string;
  staging?: string;
  dev: string;
  ino: string;
  size: number;
  sha256: string;
};
export interface SaveRecord {
  intend(i: { target: string; staging?: string; size: number; sha256: string }): void;
  created(i: { path: string; dev: string; ino: string }): void;
  beforePublish(i: PublishIntent): void;
}

function intendedBytes(data: FileWriteData): { size: number; sha256: string } {
  if (data instanceof Uint8Array)
    return { size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  if (data.expected) return data.expected;
  const h = createHash("sha256");
  const fd = fs.openSync(data.fromFile, fs.constants.O_RDONLY);
  const buf = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
      size += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha256: h.digest("hex") };
}

function closeQuietly(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
  }
}

function copyFileData(fd: number, data: FileWriteData): Omit<FileWriteResult, "path"> {
  const hash = createHash("sha256");
  let size = 0;
  const write = (piece: Uint8Array): void => {
    let offset = 0;
    while (offset < piece.length) {
      const n = fs.writeSync(fd, piece, offset, piece.length - offset, size + offset);
      if (n === 0)
        throw new PathRefused("writing the file stopped before all the bytes were saved");
      offset += n;
    }
    size += piece.length;
    hash.update(piece);
  };
  if (data instanceof Uint8Array) {
    write(data);
  } else {
    const src = fs.openSync(data.fromFile, "r");
    try {
      const buf = Buffer.alloc(1024 * 1024);
      for (;;) {
        const n = fs.readSync(src, buf, 0, buf.length, size);
        if (n === 0) break;
        if (data.expected && size + n > data.expected.size)
          throw new PathRefused("the saved bytes do not match the file from the chat");
        write(buf.subarray(0, n));
      }
    } finally {
      fs.closeSync(src);
    }
  }
  return { size, sha256: hash.digest("hex") };
}

function verifyDownloadBytes(fd: number, written: Omit<FileWriteResult, "path">): fs.BigIntStats {
  const before = fs.fstatSync(fd, { bigint: true });
  const hash = createHash("sha256");
  const buf = Buffer.alloc(Math.min(Math.max(1, written.size), 1024 * 1024));
  let size = 0;
  while (size < written.size) {
    const n = fs.readSync(fd, buf, 0, Math.min(buf.length, written.size - size), size);
    if (n === 0) break;
    hash.update(buf.subarray(0, n));
    size += n;
  }
  const after = fs.fstatSync(fd, { bigint: true });
  if (
    size !== written.size ||
    after.size !== BigInt(written.size) ||
    before.ctimeNs !== after.ctimeNs ||
    after.nlink !== 1n ||
    hash.digest("hex") !== written.sha256
  ) {
    throw new PathRefused("the saved bytes could not be verified");
  }
  return after;
}

function withSameDownloadChain<T>(held: HeldChain, use: (current: HeldChain) => T | undefined): T {
  for (let i = 0; i < FENCE_TRIES; i++) {
    const current = HeldChain.hold(held.dir);
    try {
      if (
        current.steps.length !== held.steps.length ||
        current.steps.some((step, i) => !sameIdent(step.st, held.steps[i]?.st))
      ) {
        throw new PathRefused(FENCE_BROKE(held.dir));
      }
      const result = use(current);
      if (result !== undefined) return result;
    } finally {
      current.close();
    }
  }
  throw new PathRefused(FENCE_BROKE(held.dir));
}

function writeNewFileNoLinks(
  a: FileAccess,
  held: HeldChain,
  target: string,
  data: FileWriteData,
  record?: SaveRecord,
): FileWriteResult {
  const name = path.basename(target);
  const want = record ? intendedBytes(data) : undefined;
  if (record && want) record.intend({ target, ...want });
  const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | O_NONBLOCK;
  let fd: number | undefined;
  let owned = false;
  const cleanUp = (made: number): void => {
    if (held.removeOwnedEntry(name, made) === "gone") return;
    try {
      const st = fs.fstatSync(made, { bigint: true });
      if (st.nlink === 1n) fs.ftruncateSync(made, 0);
    } catch {
    }
    throw new PathRefused(
      `Baoboo could not finish saving ${target} and could not remove the unfinished file. Delete it by hand.`,
    );
  };
  try {
    for (let i = 0; i < FENCE_TRIES && fd === undefined; i++) {
      const current = HeldChain.hold(held.dir);
      try {
        if (
          current.steps.length !== held.steps.length ||
          current.steps.some((step, k) => !sameIdent(step.st, held.steps[k]?.st))
        ) {
          throw new PathRefused(FENCE_BROKE(held.dir));
        }
        decide(a, { path: target, chain: current.steps, missing: [name] });
        let made: number;
        try {
          made =
            process.platform === "linux"
              ? fs.openSync(`/proc/self/fd/${current.lastFd}/${name}`, flags | O_NOFOLLOW, 0o600)
              : openNoLinks(path.join(current.dir, name), flags, 0o600);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new FileExists(target);
          throw e;
        }
        if (current.holds()) {
          fd = made;
          owned = true;
          if (record) {
            const st = fs.fstatSync(made, { bigint: true });
            record.created({ path: target, dev: String(st.dev), ino: String(st.ino) });
          }
        } else {
          try {
            cleanUp(made);
          } finally {
            closeQuietly(made);
          }
        }
      } finally {
        current.close();
      }
    }
    if (fd === undefined) throw new PathRefused(FENCE_BROKE(held.dir));
    fs.fchmodSync(fd, 0o600);
    const written = copyFileData(fd, data);
    fs.fsyncSync(fd);
    const verified = verifyDownloadBytes(fd, written);
    const expected = data instanceof Uint8Array ? undefined : data.expected;
    if (expected && (written.size !== expected.size || written.sha256 !== expected.sha256))
      throw new PathRefused("the saved bytes do not match the file from the chat");
    const ownFd = fd;
    withSameDownloadChain(held, (current) => {
      decide(a, {
        path: target,
        chain: [...current.steps, { path: target, name, st: verified }],
        missing: [],
      });
      if (!current.holds()) return undefined;
      if (!current.entryIs(name, ownFd))
        throw new PathRefused(`the saved file is no longer at ${target}, so it was not saved`);
      record?.beforePublish({
        target,
        dev: String(verified.dev),
        ino: String(verified.ino),
        size: written.size,
        sha256: written.sha256,
      });
      return true;
    });
    owned = false;
    return { path: target, ...written };
  } catch (e) {
    if (owned && fd !== undefined) {
      cleanUp(fd);
    }
    throw plainWriteError(e, target);
  } finally {
    if (fd !== undefined) closeQuietly(fd);
  }
}

function writeNewFile(
  a: FileAccess,
  held: HeldChain,
  target: string,
  data: FileWriteData,
  record?: SaveRecord,
): FileWriteResult {
  const name = path.basename(target);
  const temp = `.baoboo-download-${randomUUID()}`;
  const names = { dir: held.dir, dirFd: held.lastFd, temp, target: name };
  let id: Ident | undefined;
  let fd: number | undefined;
  let committed = false;
  try {
    if (record)
      record.intend({ target, staging: path.join(held.dir, temp), ...intendedBytes(data) });
    const staged = withSameDownloadChain(held, (current) => {
      decide(a, { path: target, chain: current.steps, missing: [name] });
      if (current.holds()) return createDownloadTemp(names);
      return undefined;
    });
    id = staged.id;
    fd = staged.fd;
    record?.created({ path: path.join(held.dir, temp), dev: String(id.dev), ino: String(id.ino) });
    const opened =
      fd ??
      withSameDownloadChain(held, (current) =>
        current.openIn(temp, fs.constants.O_RDWR | O_NONBLOCK),
      );
    const st = fs.fstatSync(opened, { bigint: true });
    if (!sameIdent(st, id)) {
      if (opened === fd) fd = undefined;
      closeQuietly(opened);
      throw new PathRefused("the private download file changed while Baoboo was opening it");
    }
    fd = opened;
    if (!st.isFile() || st.nlink !== 1n)
      throw new PathRefused("the private download file changed while Baoboo was opening it");

    fs.fchmodSync(opened, 0o600);
    const written = copyFileData(opened, data);
    fs.fsyncSync(opened);
    const verified = verifyDownloadBytes(opened, written);
    const expected = data instanceof Uint8Array ? undefined : data.expected;
    if (expected && (written.size !== expected.size || written.sha256 !== expected.sha256)) {
      throw new PathRefused("the saved bytes do not match the file from the chat");
    }

    try {
      withSameDownloadChain(held, (current) => {
        const stat = fs.fstatSync(opened, { bigint: true });
        if (stat.ctimeNs !== verified.ctimeNs)
          throw new PathRefused("the private download file changed before it could be published");
        decide(a, {
          path: target,
          chain: [...current.steps, { path: target, name, st: stat }],
          missing: [],
        });
        if (!current.holds()) return undefined;
        record?.beforePublish({
          target,
          staging: path.join(held.dir, temp),
          dev: String(stat.dev),
          ino: String(stat.ino),
          size: written.size,
          sha256: written.sha256,
        });
        publishDownloadTemp(names, stat, written.size, opened);
        committed = true;
        return true;
      });
    } catch (e) {
      if (!(e instanceof NoHardLinks)) throw e;
      discardStaged(names, id, opened);
      id = undefined;
      return writeNewFileNoLinks(a, held, target, data, record);
    }
    let leftover: string | undefined;
    for (let i = 0; i < 3; i++) {
      try {
        cleanDownloadTemp(names, id);
        leftover = undefined;
        break;
      } catch {
        leftover = path.join(held.dir, temp);
      }
    }
    id = undefined;
    return { path: target, ...written, ...(leftover ? { stagingLeftover: leftover } : {}) };
  } catch (e) {
    if (e instanceof PathRefused) throw e;
    if (e instanceof DownloadCollision) throw new FileExists(target);
    const plain = plainWriteError(e, target);
    if (plain !== e) throw plain;
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EHELPER")
      throw new PathRefused(
        "Baoboo cannot save downloads on this Mac because a system tool it needs is missing",
      );
    if (code === "EHELPERRUN")
      throw new PathRefused(
        "Baoboo could not run a system tool it needs to save this download. Try again.",
      );
    if (code === "EPUBMISMATCH")
      throw new PathRefused(
        `something else appeared at ${target} while the file was being saved; it was left untouched and the download was not saved`,
      );
    if (code === "ENOENT" || code === "ESTALE" || isLinkError(e))
      throw new PathRefused(`the private download file or its folder changed: ${target}`);
    if (code === "ENOTSUP")
      throw new PathRefused(
        `this folder cannot be used for downloads; choose another folder: ${target}`,
      );
    throw e;
  } finally {
    if (id !== undefined && !committed) discardStaged(names, id, fd);
    if (fd !== undefined) closeQuietly(fd);
  }
}

function discardStaged(names: DownloadNames, id: Ident, fd: number | undefined): void {
  try {
    cleanDownloadTemp(names, id);
  } catch {
    if (fd === undefined) return;
    try {
      const st = fs.fstatSync(fd, { bigint: true });
      if (sameIdent(st, id) && st.nlink === 1n) fs.ftruncateSync(fd, 0);
    } catch {
    }
  }
}

export function writeVerifiedFile(
  a: FileAccess,
  dest: string,
  data: FileWriteData,
  opts: { exclusive?: boolean; record?: SaveRecord } = {},
): FileWriteResult {
  const w0 = walkPath(dest);
  if (typeof w0 === "string") throw new PathRefused(w0);
  if (w0.missing.length > 1) {
    decide(a, {
      path: w0.path,
      chain: folderChain(w0.chain[w0.chain.length - 1]!.path),
      missing: w0.missing,
    });
    ensureVerifiedFolder(a, path.dirname(w0.path));
  }
  const target = w0.path;
  const parent = path.dirname(target);
  const name = path.basename(target);
  const W = fs.constants.O_WRONLY | O_NONBLOCK;
  for (let i = 0; i < FENCE_TRIES; i++) {
    const held = HeldChain.hold(parent);
    try {
      decide(a, { path: target, chain: held.steps, missing: [name] });
      let fd: number | undefined;
      let cutAway = false;
      try {
        return writeNewFile(a, held, target, data, opts.record);
      } catch (e) {
        if (!(e instanceof FileExists) || opts.exclusive) throw e;
      }
      try {
        fd = held.openIn(name, W);
      } catch (e) {
        if (e instanceof PathRefused) throw e;
        if (isLinkError(e)) throw new PathRefused(LINK(dest));
        if ((e as NodeJS.ErrnoException).code === "EISDIR")
          throw new PathRefused(`it is a folder: ${dest}`);
        throw new PathRefused(`it cannot be written: ${dest}`);
      }
      if (fd === undefined) continue;
      try {
        const st = fs.fstatSync(fd, { bigint: true });
        if (!st.isFile()) throw new PathRefused(`it is not a regular file: ${dest}`);
        const chain = [...held.steps];
        chain.push({ path: target, name, st });
        decide(a, { path: target, chain, missing: [] });
        fs.ftruncateSync(fd, 0);
        cutAway = true;
        fs.fchmodSync(fd, 0o600);
        const written = copyFileData(fd, data);
        fs.fsyncSync(fd);
        return { path: target, ...written };
      } catch (e) {
        if (cutAway) held.unlinkIfSame(name, fd);
        throw plainWriteError(e, target);
      } finally {
        closeQuietly(fd);
      }
    } finally {
      held.close();
    }
  }
  throw new PathRefused(FENCE_BROKE(parent));
}

export function ensureVerifiedFolder(a: FileAccess, dir: string): Ident {
  const w0 = walkPath(dir);
  if (typeof w0 === "string") throw new PathRefused(w0);
  if (w0.missing.length > 0) {
    const deepest = w0.chain[w0.chain.length - 1]!.path;
    decide(a, { path: w0.path, chain: folderChain(deepest), missing: w0.missing });
  }
  const liveRoot = trustedIdent(path.resolve(a.workspacesDir));
  const ownName = aiFolderName(a.handle);
  const liveOwn = (): Ident | undefined =>
    ownName === undefined
      ? undefined
      : trustedIdent(path.join(path.resolve(a.workspacesDir), ownName));
  const pins = a.pins;
  const rootId =
    pins === undefined
      ? liveRoot
      : pins.root !== undefined && pins.root.tail.length === 0 && sameIdent(pins.root.id, liveRoot)
        ? liveRoot
        : undefined;
  const ownId = (): Ident | undefined => {
    const now = liveOwn();
    if (pins === undefined) return now;
    if (pins.own !== undefined) return sameIdent(pins.own, now) ? now : undefined;
    return rootId !== undefined ? now : undefined;
  };
  let cur = w0.chain[w0.chain.length - 1]!.path;
  for (const name of w0.missing) {
    const parentId = identOf(folderStat(cur));
    if (!sameIdent(parentId, rootId) && !sameIdent(parentId, ownId()))
      throw new PathRefused(
        `the folder ${path.join(cur, name)} does not exist; create it first or choose a folder that exists`,
      );
    cur = path.join(cur, name);
    try {
      fs.mkdirSync(cur, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST")
        throw new PathRefused(`it cannot be created: ${cur}`);
    }
  }
  const w = descriptorWalk(w0.path);
  const last = w.chain[w.chain.length - 1]!;
  if (w.missing.length > 0 || !last.st.isDirectory()) throw new PathRefused(`not a folder: ${dir}`);
  decide(a, w);
  return identOf(last.st);
}

export function pinnedProject(pin: PinnedRoot | undefined): string | undefined {
  const a = pin?.anchor;
  if (!pin || !a || a.real === undefined || a.tail.length !== 0 || pinsHold([pin]))
    return undefined;
  return a.real;
}
