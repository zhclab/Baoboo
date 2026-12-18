// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import {
  SCRATCH_PROJECT,
  TEST_TEXT,
  diff,
  readConfig,
  realHome,
  snapshot,
} from "../scripts/lib/home-snapshot.mjs";
import { APPS } from "../src/adapters/apps/index.js";
import { readEntryAt, targetPath } from "../src/adapters/connect.js";
import type { ConfigTarget } from "../src/adapters/apps/types.js";

const FAILURE =
  /^(a (test folder was added|host registration names a test folder|host config could not be read|baoboo entry|real config names this run's own folder)|the baoboo registration changed)/;


export function watchedBaobooEntries(home: string, env: NodeJS.ProcessEnv): Map<string, string> {
  const out = new Map<string, string>();
  const put = (k: string, t: ConfigTarget, file: string): void => {
    const e = readEntryAt(t, file);
    out.set(
      k,
      e === "unreadable" ? "<unreadable>" : e === undefined ? "<absent>" : JSON.stringify(e),
    );
  };
  for (const app of APPS) {
    const t = app.config;
    if (!t) continue;
    let file: string;
    try {
      file = targetPath(t, home, { env, cwd: home });
    } catch (e) {
      out.set(`${app.id} (no location)`, `<unreadable>: ${String(e).slice(0, 120)}`);
      continue;
    }
    put(`${app.id} ${file}`, t, file);
    if (t.host === "claudeCode" && t.format === "json") {
      const r = readConfig(file);
      if (r.state === "unreadable") out.set(`${app.id} ${file} projects`, "<unreadable>");
      if (r.state !== "ok") continue;
      const projects = (r.json as { projects?: Record<string, unknown> }).projects ?? {};
      for (const dir of Object.keys(projects))
        put(
          `${app.id} ${file} projects[${JSON.stringify(dir)}]`,
          { ...t, key: ["projects", dir, "mcpServers"] },
          file,
        );
    }
  }
  return out;
}

export function connectFiles(home: string, env: NodeJS.ProcessEnv): string[] {
  const out = new Set<string>();
  for (const app of APPS)
    if (app.config)
      try {
        out.add(targetPath(app.config, home, { env, cwd: home }));
      } catch {
      }
  return [...out];
}

export function appServerLists(home: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, Record<string, unknown> | string> = {};
  for (const app of APPS) {
    const t = app.config;
    if (!t || t.host === "claudeCode" || t.format === "toml-block" || t.key.length === 0) continue;
    let file: string;
    try {
      file = targetPath(t, home, { env, cwd: home });
    } catch {
      continue;
    }
    if (!fs.existsSync(file)) {
      out[file] ??= "<absent>";
      continue;
    }
    const v = readEntryAt({ ...t, key: t.key.slice(0, -1) }, file, t.key.at(-1));
    if (v === "unreadable") {
      out[file] = "<unreadable>";
      continue;
    }
    const cur = out[file];
    const servers = typeof cur === "object" ? cur : {};
    for (const [n, e] of Object.entries(v ?? {})) servers[`${t.key.join(".")}.${n}`] = e;
    if (cur !== "<unreadable>") out[file] = servers;
  }
  return Object.fromEntries(
    Object.entries(out).map(([f, v]) => [f, typeof v === "string" ? v : JSON.stringify(v)]),
  );
}

export function baobooEntryChanges(a: Map<string, string>, b: Map<string, string>): string[] {
  const out: string[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k) ?? "<absent>";
    const y = b.get(k) ?? "<absent>";
    if (x === y) continue;
    const what =
      x.startsWith("<unreadable>") || y.startsWith("<unreadable>")
        ? "could not be checked (unreadable at the start or the end)"
        : x === "<absent>"
          ? "added"
          : y === "<absent>"
            ? "removed"
            : "changed";
    out.push(
      `a baoboo entry of ${k} was ${what} during the run: ${x.slice(0, 300)} -> ${y.slice(0, 300)}`,
    );
  }
  return out;
}

export function realHostEnv(): NodeJS.ProcessEnv {
  try {
    return JSON.parse(process.env.BAOBOO_TEST_REAL_HOST_VARS ?? "{}") as NodeJS.ProcessEnv;
  } catch {
    return {};
  }
}

export function restoreLoginEntry(dir: string, before: unknown): string | undefined {
  const file = path.join(dir, ".claude.json");
  const now = readConfig(file);
  if (now.state !== "ok") return undefined;
  const j = now.json as { mcpServers?: Record<string, unknown> };
  const cur = j.mcpServers?.baoboo;
  if (cur === undefined || JSON.stringify(cur) === JSON.stringify(before)) return undefined;
  if (!TEST_TEXT.test(JSON.stringify(cur))) return undefined;
  const servers = { ...(j.mcpServers ?? {}) };
  if (before === undefined) delete servers.baoboo;
  else servers.baoboo = before;
  const tmp = `${file}.scratch-${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...j, mcpServers: servers }, null, 2) + "\n", {
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
  return `removed the test's own baoboo registration from the test login ${file}: ${JSON.stringify(cur).slice(0, 300)}`;
}

const OUR_PROJECT_SLUG =
  /^-(private-)?(tmp|var-folders|var-tmp)-|(^|-)(baoboo-test-run-|baoboo-e2e-|bb-smoke)/;
const projectFolders = (dir: string): Set<string> => {
  try {
    return new Set(fs.readdirSync(path.join(dir, "projects")));
  } catch {
    return new Set();
  }
};

const baobooOf = (dir: string): unknown => {
  const r = readConfig(path.join(dir, ".claude.json"));
  return r.state === "ok"
    ? (r.json as { mcpServers?: Record<string, unknown> }).mcpServers?.baoboo
    : undefined;
};

export function alreadyInRealConfig(
  snap: { projects?: Record<string, { state: string; keys?: string[] }>; logins?: string[] },
  entries: Map<string, string>,
): string | undefined {
  const logins = snap.logins ?? [];
  const found: string[] = [];
  for (const [f, x] of Object.entries(snap.projects ?? {}))
    if (x.state === "ok" && !logins.includes(f))
      for (const k of x.keys ?? []) if (SCRATCH_PROJECT.test(k)) found.push(`${f}: ${k}`);
  for (const [k, v] of entries)
    if (!v.startsWith("<") && TEST_TEXT.test(v) && !logins.some((l) => k.includes(` ${l}`)))
      found.push(`${k}: ${v.slice(0, 200)}`);
  return found.length
    ? `test entries already in the real config when this run started (left by an earlier run, not removed): ${found.join("; ")}`
    : undefined;
}

export function watchRealConfig(
  home: string,
  configDirs: string[] = [],
  env: NodeJS.ProcessEnv = {},
  runRoot: string | undefined = process.env.BAOBOO_TEST_RUN_ROOT,
): () => string[] {
  const appFiles = connectFiles(home, env);
  const appServers = (): Record<string, string> => appServerLists(home, env);
  const before = snapshot(home, configDirs, appFiles, { runRoot, appServers });
  const entriesNow = (): Map<string, string> => {
    const m = watchedBaobooEntries(home, env);
    for (const d of configDirs)
      for (const [k, v] of watchedBaobooEntries(home, { ...env, CLAUDE_CONFIG_DIR: d }))
        if (k.includes(` ${path.join(d, ".claude.json")}`)) m.set(k, v);
    return m;
  };
  const entriesBefore = entriesNow();
  const already = alreadyInRealConfig(before, entriesBefore);
  if (already) process.stderr.write(`real config watch: ${already}\n`);
  const loginEntries = configDirs.map((d) => [d, baobooOf(d)] as const);
  const loginProjects = configDirs.map((d) => [d, projectFolders(d)] as const);
  return () => {
    const reported: string[] = [];
    for (const [d, was] of loginEntries) {
      const r = restoreLoginEntry(d, was);
      if (r) reported.push(r);
    }
    for (const [d, had] of loginProjects)
      for (const n of projectFolders(d))
        if (!had.has(n) && OUR_PROJECT_SLUG.test(n))
          reported.push(`left in the test login by this run: ${path.join(d, "projects", n)}`);
    const { changed, note } = diff(
      before,
      snapshot(home, configDirs, appFiles, { runRoot, appServers }),
    );
    changed.push(...baobooEntryChanges(entriesBefore, entriesNow()));
    reported.push(
      ...note.filter(
        (l) =>
          l.startsWith("a host registration changed") ||
          l.startsWith("a project was recorded in the test login") ||
          l.startsWith("a temporary folder was recorded as a project by another program"),
      ),
    );
    for (const l of reported) process.stderr.write(`real config watch: ${l}\n`);
    const leaked = changed.filter((l) => FAILURE.test(l));
    if (leaked.length > 0)
      throw new Error(
        `REAL CLAUDE CODE CONFIG TOUCHED BY THIS TEST RUN, OR NOT CHECKED (${home}):\n  ${leaked.join("\n  ")}\n` +
          "Start every host through core/scratch-host.ts (scratch HOME and CLAUDE_CONFIG_DIR).",
      );
    return reported;
  };
}

export default function setup(): () => void {
  const login = process.env.BAOBOO_REALHOST_CONFIG_DIR;
  const check = watchRealConfig(realHome(), login ? [login] : [], realHostEnv());
  return () => void check();
}
