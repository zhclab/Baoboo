// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import {
  ASK_SECRET_FOLDER_PATHS,
  ASK_SECRET_FOLDER_RE,
  ASK_SECRET_PATH_RE,
  SECRET_FILE_PATHS,
} from "../session-bind/secret-files.js";

export const LINK_WALK_MAX = 400_000;
export const LINK_DENY_MAX = 5_000;

export type LinkVerdict =
  | {
      ok: true;
      deny: string[];
      denyDirs: string[];
    }
  | { ok: false; detail: string };

export interface LinkFs {
  readdir(dir: string): fs.Dirent[];
  lstat(p: string): { dev: number; ino: number; nlink: number; isFile(): boolean };
  realpath?(p: string): string;
  isDir?(p: string): boolean;
}

const realFs: LinkFs = {
  readdir: (d) => fs.readdirSync(d, { withFileTypes: true }),
  lstat: (p) => fs.lstatSync(p),
  realpath: (p) => fs.realpathSync(p),
  isDir: (p) => fs.statSync(p).isDirectory(),
};

const RULE_FOLDERS: readonly string[] = [
  ...new Set(
    [...SECRET_FILE_PATHS, ...ASK_SECRET_FOLDER_PATHS]
      .filter((g) => g.includes("/"))
      .flatMap((g) => {
        const parts = g
          .split("/")
          .slice(0, -1)
          .filter((x) => x && !/[*?]/.test(x));
        return parts.map((_, i) =>
          parts
            .slice(0, i + 1)
            .join("/")
            .toLowerCase(),
        );
      }),
  ),
];

const isRuleFolder = (r: string): boolean => {
  const t = r.toLowerCase();
  if (!t) return false;
  return (
    ASK_SECRET_FOLDER_RE.test(`${t}/x`) ||
    RULE_FOLDERS.some(
      (d) => d === t || d.startsWith(`${t}/`) || d.endsWith(`/${t}`) || t.endsWith(`/${d}`),
    )
  );
};

const rel = (project: string, n: string): string =>
  path.relative(project, n).split(path.sep).join("/");

export const isAskSecretPath = (rel: string): boolean =>
  ASK_SECRET_PATH_RE.test(rel.split(path.sep).join("/"));

export function hardLinkDenies(
  project: string,
  isSecretPath: (rel: string) => boolean = isAskSecretPath,
  o: { fs?: LinkFs; walkMax?: number; denyMax?: number } = {},
): LinkVerdict {
  const f = o.fs ?? realFs;
  const walkMax = o.walkMax ?? LINK_WALK_MAX;
  const groups = new Map<string, { nlink: number; names: string[] }>();
  const stack = [project];
  const links: string[] = [];
  let seen = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = f.readdir(dir);
    } catch {
      return { ok: false, detail: `cannot list ${dir}` };
    }
    for (const e of entries) {
      if (++seen > walkMax) return { ok: false, detail: `more than ${walkMax} entries to check` };
      const p = path.join(dir, e.name);
      if (e.isDirectory())
        stack.push(p);
      else if (e.isSymbolicLink()) links.push(p);
      else if (e.isFile()) {
        let st: ReturnType<LinkFs["lstat"]>;
        try {
          st = f.lstat(p);
        } catch {
          return { ok: false, detail: `cannot examine ${p}` };
        }
        if (!st.isFile() || st.nlink < 2) continue;
        const k = `${st.dev}:${st.ino}`;
        const g = groups.get(k) ?? { nlink: st.nlink, names: [] };
        g.names.push(p);
        groups.set(k, g);
      }
    }
  }
  const deny: string[] = [];
  const denyDirs: string[] = [];
  if (links.length && f.realpath) {
    let realProject: string;
    try {
      realProject = f.realpath(project);
    } catch {
      return { ok: false, detail: `cannot examine ${project}` };
    }
    for (const p of links) {
      let target: string;
      try {
        target = f.realpath(p);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ELOOP" || code === "ENOTDIR") continue;
        return { ok: false, detail: `cannot examine ${p}` };
      }
      const r = rel(realProject, target);
      if (r === ".." || r.startsWith("../") || path.isAbsolute(r)) continue;
      let dir: boolean;
      try {
        dir = f.isDir?.(target) ?? false;
      } catch {
        return { ok: false, detail: `cannot examine ${p}` };
      }
      if (dir ? isRuleFolder(r) : r !== "" && isSecretPath(r)) {
        if (!ASK_SECRET_FOLDER_RE.test(rel(project, p))) (dir ? denyDirs : deny).push(p);
      }
    }
  }
  for (const g of groups.values())
    if (g.names.length < g.nlink || g.names.some((n) => isSecretPath(path.relative(project, n))))
      deny.push(...g.names.filter((n) => !ASK_SECRET_FOLDER_RE.test(rel(project, n))));
  if (deny.length + denyDirs.length > (o.denyMax ?? LINK_DENY_MAX))
    return { ok: false, detail: `${deny.length + denyDirs.length} linked files to deny` };
  return { ok: true, deny: deny.sort(), denyDirs: denyDirs.sort() };
}
