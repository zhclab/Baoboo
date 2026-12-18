// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { constants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  HeldChain,
  pinnedProject,
  sameIdent,
  type Ident,
  type PinnedRoot,
} from "../core/path-identity.js";
import { readNativeListing } from "./list-folder-native.js";
import { scanSecrets } from "../session-bind/secrets.js";
import {
  ASK_SECRET_FOLDER_RE,
  ASK_SECRET_PATH_RE,
  SECRET_FOLDER_DIR_RE,
} from "../session-bind/secret-files.js";

export const LIST_FOLDER_MAX = 200;

export const listFolderHooks: {
  beforeList?: () => void | Promise<void>;
  nativeRead?: typeof readNativeListing;
  afterNames?: () => void | Promise<void>;
  beforeRecheck?: () => void | Promise<void>;
  beforeChild?: (name: string) => void | Promise<void>;
} = {};

const identOf = (st: { dev: bigint; ino: bigint }): Ident => ({ dev: st.dev, ino: st.ino });
const OPEN_DIR = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0);
const parentIsPinned = async (p: string, id: Ident): Promise<boolean> => {
  try {
    return sameIdent(identOf(await fs.stat(p, { bigint: true })), id);
  } catch {
    return false;
  }
};
type Row = { name: string; kind: "dir" | "file" | "link" | "other"; size: number; mtime: Date };
async function childRow(p: string, name: string, dirId: Ident): Promise<Row | null> {
  const bare: Row = { name, kind: "other", size: 0, mtime: new Date(0) };
  let lst;
  try {
    lst = await fs.lstat(p, { bigint: true });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : bare;
  }
  if (lst.isSymbolicLink()) return { ...bare, kind: "link" };
  if (!lst.isDirectory() && !lst.isFile()) return bare;
  let h: FileHandle | undefined;
  try {
    h = await fs.open(
      p,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (constants.O_NOCTTY ?? 0),
    );
    const st = await h.stat({ bigint: true });
    if (
      st.dev !== dirId.dev ||
      !(st.isDirectory() || st.isFile()) ||
      (st.isFile() && st.nlink > 1n)
    )
      return bare;
    return {
      name,
      kind: st.isDirectory() ? "dir" : "file",
      size: Number(st.size),
      mtime: new Date(Number(st.mtimeMs)),
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    if (code === "ELOOP") return { ...bare, kind: "link" };
    return bare;
  } finally {
    await h?.close().catch(() => undefined);
  }
}
const NOT_THE_SAME = {
  ok: false as const,
  why: "the project folder was moved or replaced while it was being listed, so it cannot be listed.",
};

export type ListResult = { ok: true; text: string } | { ok: false; why: string };
const FINAL_FENCE_REFUSAL = Symbol("final held-folder fence refusal");
type ListAttempt = ListResult | typeof FINAL_FENCE_REFUSAL;
const FINAL_FENCE_BACKOFF_MS = [20, 40] as const;

const posix = (p: string): string => p.split(path.sep).join("/");

export function isHiddenPath(rel: string): boolean {
  const r = rel.replace(/^\.\//, "").replace(/\/+$/, "");
  if (r === "" || r === ".") return false;
  return (
    ASK_SECRET_PATH_RE.test(r) ||
    ASK_SECRET_FOLDER_RE.test(r) ||
    ASK_SECRET_FOLDER_RE.test(`${r}/x`) ||
    SECRET_FOLDER_DIR_RE.test(r)
  );
}

const inside = (root: string, p: string): boolean => {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const when = (d: Date): string => {
  const iso = d.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 13)}${iso.slice(14, 16)} UTC`;
};

export async function listPinnedProjectFolder(
  pin: PinnedRoot | undefined,
  rel: unknown,
): Promise<ListResult> {
  for (const backoff of FINAL_FENCE_BACKOFF_MS) {
    const result = await listPinnedProjectFolderAttempt(pin, rel);
    if (result !== FINAL_FENCE_REFUSAL) return result;
    await pause(backoff);
  }
  const result = await listPinnedProjectFolderAttempt(pin, rel);
  return result === FINAL_FENCE_REFUSAL ? NOT_THE_SAME : result;
}

async function listPinnedProjectFolderAttempt(
  pin: PinnedRoot | undefined,
  rel: unknown,
): Promise<ListAttempt> {
  const project = pinnedProject(pin);
  if (project === undefined)
    return {
      ok: false,
      why: "the project folder was moved or replaced after this request arrived, so it cannot be listed.",
    };
  let held: FileHandle | undefined;
  try {
    held = await fs.open(project, OPEN_DIR);
    const id = pin?.anchor?.id;
    if (!sameIdent(identOf(await held.stat({ bigint: true })), id)) return NOT_THE_SAME;
    return await listProjectFolderAttempt(project, rel, id, held);
  } catch {
    return { ok: false, why: "the project folder could not be read on this computer." };
  } finally {
    await held?.close().catch(() => undefined);
  }
}

export async function listProjectFolder(
  root: string,
  rel: unknown,
  rootIdent?: Ident,
): Promise<ListResult> {
  const result = await listProjectFolderAttempt(root, rel, rootIdent);
  return result === FINAL_FENCE_REFUSAL ? NOT_THE_SAME : result;
}

async function listProjectFolderAttempt(
  root: string,
  rel: unknown,
  rootIdent?: Ident,
  pinnedHandle?: FileHandle,
): Promise<ListAttempt> {
  const want = rel === undefined || rel === null || rel === "" ? "." : rel;
  if (typeof want !== "string" || want.length > 1024 || want.includes("\0"))
    return { ok: false, why: "path must be a folder inside the project, such as . or src." };
  if (path.isAbsolute(want) || /^[A-Za-z]:/.test(want))
    return { ok: false, why: "give the folder relative to the project, such as . or src." };
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    return { ok: false, why: "the project folder could not be read on this computer." };
  }
  const joined = path.resolve(realRoot, want);
  if (!inside(realRoot, joined))
    return { ok: false, why: "that folder is outside the shared project, so it is not shared." };
  const relFromRoot = posix(path.relative(realRoot, joined));
  if (isHiddenPath(relFromRoot))
    return { ok: false, why: "that folder is not shared, so it cannot be listed." };
  let real: string;
  try {
    real = await fs.realpath(joined);
  } catch {
    return { ok: false, why: "there is no such folder in the project." };
  }
  const canonicalRel = posix(path.relative(realRoot, real));
  if (!inside(realRoot, real) || isHiddenPath(canonicalRel))
    return { ok: false, why: "that folder is not shared, so it cannot be listed." };
  const rows: Row[] = [];
  let hiddenByRule = 0;
  const hiddenName = (name: string, native = false): boolean => {
    const nested = (folder: string) => (folder === "" ? name : `${folder}/${name}`);
    if (
      isHiddenPath(nested(relFromRoot)) ||
      (canonicalRel !== relFromRoot && isHiddenPath(nested(canonicalRel))) ||
      (native && /[\p{Cc}\u2028\u2029]/u.test(name))
    ) {
      hiddenByRule++;
      return true;
    }
    return false;
  };
  let rootHandle: FileHandle | undefined;
  let dirHandle: FileHandle | undefined;
  let chain: HeldChain | undefined;
  try {
    if (!(await fs.stat(real)).isDirectory())
      return { ok: false, why: "that is a file, not a folder. Read it with the Read tool." };
    rootHandle = await fs.open(realRoot, OPEN_DIR);
    dirHandle = await fs.open(real, OPEN_DIR);
    const rootId = identOf(await rootHandle.stat({ bigint: true }));
    const dirId = identOf(await dirHandle.stat({ bigint: true }));
    if (rootIdent !== undefined && !sameIdent(rootId, rootIdent)) return NOT_THE_SAME;
    if (dirId.dev !== rootId.dev)
      return { ok: false, why: "that folder is on another volume, so it is not shared." };
    const operationRoot = pinnedHandle ?? rootHandle;
    let nativeRows = false;
    if (process.platform === "darwin") {
      const result = await (listFolderHooks.nativeRead ?? readNativeListing)(
        operationRoot.fd,
        canonicalRel === "" ? [] : canonicalRel.split("/"),
      );
      if (result.kind === "refused") {
        if (result.code === "changed") return NOT_THE_SAME;
        if (result.code === "limit")
          return {
            ok: false,
            why: "that folder is too large to list at once. Try listing a smaller folder.",
          };
        return { ok: false, why: "that folder could not be read." };
      }
      if (result.kind === "rows") {
        if (!sameIdent(result.leaf, dirId)) return NOT_THE_SAME;
        nativeRows = true;
        for (const row of result.rows) {
          if (hiddenName(row.name, true)) continue;
          const hasMetadata =
            row.mtimeMs !== undefined &&
            (row.kind === "dir" || (row.kind === "file" && row.size !== undefined));
          rows.push({
            name: row.name,
            kind: row.kind === "link" ? "link" : hasMetadata ? row.kind : "other",
            size: hasMetadata ? (row.size ?? 0) : 0,
            mtime: new Date(hasMetadata ? (row.mtimeMs ?? 0) : 0),
          });
        }
      }
    }
    if (!nativeRows) {
      if (process.platform === "darwin") {
        chain = HeldChain.hold(real);
        const rootStep = chain.steps.findIndex((step) => step.path === realRoot);
        if (
          rootStep < 0 ||
          !sameIdent(identOf(chain.steps[rootStep]!.st), rootId) ||
          !sameIdent(identOf(chain.steps.at(-1)!.st), dirId)
        )
          return NOT_THE_SAME;
        if (chain.steps.slice(rootStep).some((step) => step.st.dev !== rootId.dev))
          return { ok: false, why: "that folder is on another volume, so it is not shared." };
      }
      await listFolderHooks.beforeList?.();
      if (chain && !chain.holds()) return NOT_THE_SAME;
      const via = process.platform === "linux" ? `/proc/self/fd/${dirHandle.fd}` : real;
      const names = await fs.readdir(via);
      await listFolderHooks.afterNames?.();
      if (chain && !chain.holds()) return NOT_THE_SAME;
      for (const name of names) {
        if (hiddenName(name)) continue;
        try {
          await listFolderHooks.beforeChild?.(name);
          if (!(await parentIsPinned(real, dirId))) return NOT_THE_SAME;
          const row = await childRow(path.join(via, name), name, dirId);
          if (!(await parentIsPinned(real, dirId))) return NOT_THE_SAME;
          if (row) rows.push(row);
        } catch {
        }
      }
    }
    await listFolderHooks.beforeRecheck?.();
    const [rootNow, dirNow, realNow, rootH, dirH] = await Promise.all([
      fs.stat(realRoot, { bigint: true }),
      fs.stat(real, { bigint: true }),
      fs.realpath(joined),
      (nativeRows ? operationRoot : rootHandle).stat({ bigint: true }),
      dirHandle.stat({ bigint: true }),
    ]);
    if (
      !sameIdent(identOf(rootNow), rootId) ||
      !sameIdent(identOf(dirNow), dirId) ||
      !sameIdent(identOf(rootH), rootId) ||
      !sameIdent(identOf(dirH), dirId) ||
      realNow !== real
    )
      return NOT_THE_SAME;
    if (chain !== undefined && !chain.holds()) return FINAL_FENCE_REFUSAL;
  } catch {
    return { ok: false, why: "that folder could not be read." };
  } finally {
    chain?.close();
    await rootHandle?.close().catch(() => undefined);
    await dirHandle?.close().catch(() => undefined);
  }
  rows.sort((a, b) => b.mtime.getTime() - a.mtime.getTime() || a.name.localeCompare(b.name));
  const label = relFromRoot === "" ? "." : relFromRoot;
  const lineOf = (r: (typeof rows)[number]): string =>
    r.kind === "dir"
      ? `${r.name}/  folder  ${when(r.mtime)}`
      : r.kind === "link"
        ? `${r.name}  link`
        : r.kind === "other"
          ? `${r.name}  entry`
          : `${r.name}  file  ${r.size} bytes  ${when(r.mtime)}`;
  const head = `Folder ${label}: ${rows.length} entr${rows.length === 1 ? "y" : "ies"}, newest first.`;
  const kept: string[] = [];
  let looksSecret = 0;
  let shownCount = 0;
  for (const r of rows) {
    if (shownCount >= LIST_FOLDER_MAX) break;
    const line = lineOf(r);
    if (scanSecrets([head, ...kept, line].join("\n")).hit) {
      looksSecret++;
      continue;
    }
    kept.push(line);
    shownCount++;
  }
  const more = rows.length - shownCount - looksSecret;
  const skipped = looksSecret + hiddenByRule;
  const total = shownCount + more;
  const shownHead = `Folder ${label}: ${total} entr${total === 1 ? "y" : "ies"}, newest first.`;
  return {
    ok: true,
    text: [
      shownHead,
      ...kept,
      ...(more > 0 ? [`${more} more entries are not shown. List a subfolder to see them.`] : []),
      ...(skipped > 0
        ? [
            "Some entries are not shown: their names look like passwords or keys, or they are not shared.",
          ]
        : []),
      ...(rows.length === 0 && skipped === 0 ? ["(empty)"] : []),
    ].join("\n"),
  };
}
