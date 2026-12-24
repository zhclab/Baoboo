// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import { APPS, getApp } from "../adapters/apps/index.js";
import { disconnectCommand, installed } from "./connect.js";
import { appConnected } from "../core/removal-owed.js";
import { claudeProgramPath } from "./claude-bin.js";
import {
  baobooCommand,
  locate,
  plan,
  readEntryAt,
  writeEntry,
  SERVER_NAME,
} from "../adapters/connect.js";
import type { ConfigTarget } from "../adapters/apps/types.js";
import type { HostLocation } from "../core/host-config.js";
import { homeOfEnv, hostContext } from "../core/host-paths.js";
import { knownLocations, recordWritten, restamped } from "../adapters/host-locations.js";
import { errorMessage } from "../core/util.js";
import { appEntryProblem } from "./app-entry.js";

export const SHARE_HOSTS = ["claude-code", "codex"] as const;
export type ToolsResult = {
  app: string;
  ok: boolean;
  message: string;
  changed?: boolean;
  file?: string;
  reason?: "install" | "settings";
};

const TITLE: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

export function hostsFound(
  env: NodeJS.ProcessEnv = process.env,
  opts: { claudeNeedsProgram?: boolean; claudeFolders?: string[] } = {},
): string[] {
  return APPS.filter(
    (a) =>
      (SHARE_HOSTS as readonly string[]).includes(a.id) &&
      installed(a, env, opts.claudeFolders) &&
      (!opts.claudeNeedsProgram ||
        a.id !== "claude-code" ||
        claudeProgramPath({}, env, opts.claudeFolders) !== undefined),
  ).map((a) => a.id);
}

export function registerTools(o: {
  home: string;
  agent?: string;
  env?: NodeJS.ProcessEnv;
  userHome?: string;
  hosts?: string[];
  execPath?: string;
  configDir?: string;
  cwd?: string;
}): ToolsResult[] {
  const env = o.env ?? process.env;
  const userHome = o.userHome ?? homeOfEnv(env) ?? hostContext().home;
  const res: ToolsResult[] = [];
  for (const id of o.hosts ?? hostsFound(env)) {
    try {
      const app = getApp(id);
      if (!app?.config) throw new Error(`unknown app "${id}"`);
      const cmd = baobooCommand({ env });
      const refused = appEntryProblem(cmd, o.execPath, { env });
      if (refused) {
        res.push({
          app: id,
          ok: false,
          reason: "install",
          message: `Could not set up ${TITLE[id] ?? id}: ${refused}`,
        });
        continue;
      }
      const at = locate(app.config, { env, home: userHome, cwd: o.cwd, configDir: o.configDir });
      const p = plan(app, { mode: "stdio", cmd, hostFile: at.file });
      const r = writeEntry(app.config, p.entry!, { at, name: SERVER_NAME });
      if (!r.verified) {
        res.push({
          app: id,
          ok: false,
          reason: "settings",
          file: at.file,
          message: `Could not set up ${TITLE[id] ?? id}: Baoboo's change to ${at.file} did not stick (another program may have changed the file). Close that program, then to try again, run:\n  baoboo setup`,
        });
        continue;
      }
      recordWritten(o.home, at);
      appConnected(userHome, env, o.home, id, at);
      res.push({
        app: id,
        ok: true,
        changed: r.changed,
        file: at.file,
        message: `Baoboo tools are set up in ${TITLE[id] ?? id} (${at.file}).`,
      });
    } catch (e) {
      res.push({
        app: id,
        ok: false,
        reason: "settings",
        message: `Could not set up ${TITLE[id] ?? id}. To try again, run:\n  baoboo setup\nDetails: ${errorMessage(e)}`,
      });
    }
  }
  return res;
}

export interface RewriteResult {
  app: string;
  path: string;
  state: "rewritten" | "unchanged" | "no_entry" | "not_baoboo" | "failed";
  backup?: string;
  message?: string;
}

export function withoutAgentFlag(args: unknown): string[] | undefined {
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) return undefined;
  const i = args.indexOf("mcp");
  if (i < 0) return undefined;
  const out: string[] = args.slice(0, i + 1);
  let changed = false;
  for (let k = i + 1; k < args.length; k++) {
    const a = args[k]!;
    if (a === "--agent") {
      k++;
      changed = true;
    } else if (a.startsWith("--agent=")) changed = true;
    else out.push(a);
  }
  return changed ? out : undefined;
}

function projectTargets(t: ConfigTarget, file: string): ConfigTarget[] {
  if (t.format !== "json" || !fs.existsSync(file)) return [];
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8")) as { projects?: Record<string, unknown> };
    return Object.entries(j.projects ?? {})
      .filter(([, v]) => {
        const m = (v as { mcpServers?: Record<string, unknown> } | null)?.mcpServers;
        return !!m && typeof m === "object" && SERVER_NAME in m;
      })
      .map(([dir]) => ({ ...t, key: ["projects", dir, "mcpServers"] }));
  } catch {
    return [];
  }
}

const stamp = (file: string): string => {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "none";
  }
};

export function rewriteToolEntries(o: {
  userHome: string;
  hosts?: string[];
  baobooHome?: string;
  env?: NodeJS.ProcessEnv;
}): RewriteResult[] {
  const out: RewriteResult[] = [];
  for (const id of o.hosts ?? [...SHARE_HOSTS]) {
    const app = getApp(id);
    if (!app?.config) continue;
    for (const at of knownLocations(app.config.host, {
      baobooHome: o.baobooHome,
      env: o.env,
      home: o.userHome,
    }))
      rewriteAt(app.config, at, id, out);
  }
  return out;
}

function rewriteAt(config: ConfigTarget, at: HostLocation, id: string, out: RewriteResult[]): void {
  const file = at.file;
  for (const t of [config, ...projectTargets(config, file)]) {
    const where = t === config ? file : `${file} (project ${t.key[1]})`;
    try {
      const before = stamp(file);
      const e = readEntryAt(t, file);
      if (e === "unreadable") {
        out.push({
          app: id,
          path: where,
          state: "failed",
          message:
            "The Baoboo part of this file cannot be read. To write it again, run:\n  baoboo setup",
        });
        continue;
      }
      if (!e) {
        if (t === config) out.push({ app: id, path: where, state: "no_entry" });
        continue;
      }
      if (!Array.isArray(e.args) || !(e.args as unknown[]).includes("mcp")) {
        out.push({ app: id, path: where, state: "not_baoboo" });
        continue;
      }
      const args = withoutAgentFlag(e.args);
      if (!args) {
        out.push({ app: id, path: where, state: "unchanged" });
        continue;
      }
      if (stamp(file) !== before) {
        out.push({
          app: id,
          path: where,
          state: "failed",
          message:
            "the file changed while it was being read; nothing was written, run the step again",
        });
        continue;
      }
      const r = writeEntry(t, restamped(e, { ...e, args }), { at, name: SERVER_NAME });
      out.push({
        app: id,
        path: where,
        state: r.changed ? "rewritten" : "unchanged",
        ...(r.backup ? { backup: r.backup } : {}),
      });
    } catch (err) {
      out.push({ app: id, path: where, state: "failed", message: errorMessage(err) });
    }
  }
}

export type PointState =
  | "rewritten"
  | "unchanged"
  | "no_entry"
  | "not_stdio"
  | "starts_something_else"
  | "failed";

export interface PointResult {
  app: string;
  path: string;
  state: PointState;
  backup?: string;
  message?: string;
  fingerprint?: string;
}

export function entryApps(namedApps: readonly string[]): string[] {
  const out = ["claude-code", "codex", "antigravity"];
  for (const a of namedApps) if (!out.includes(a) && getApp(a)?.config) out.push(a);
  return out;
}

const base = (p: string): string => p.split(/[\\/]/).pop() ?? p;
const sameFileId = (a: string, b: string): boolean => {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
};

export function isBaobooProgram(prefix: readonly string[], self: readonly string[]): boolean {
  if (prefix.length === self.length && prefix.every((w, i) => w === self[i])) return true;
  if (prefix.length === 1) return /^baoboo(\.cmd|\.exe)?$/i.test(base(prefix[0]!));
  if (prefix.length !== 2) return false;
  const [node, script] = prefix as [string, string];
  if (!/^node(\.exe)?$/i.test(base(node)) && node !== process.execPath) return false;
  if (self.length === 2 && sameFileId(script, self[1]!)) return true;
  if (/^baoboo(\.m?js)?$/i.test(base(script))) return true;
  return (
    /^(main\.mjs|cli\.m?js|index\.m?js)$/i.test(base(script)) &&
    script
      .split(/[\\/]/)
      .some((seg) => /^(@baoboo|baoboo|baoboo-[a-z0-9-]+|Baoboo(\.app)?)$/i.test(seg))
  );
}

function wordsOf(e: Record<string, unknown>): { words: string[]; array: boolean } | undefined {
  if (Array.isArray(e.command) && e.command.every((w) => typeof w === "string"))
    return { words: e.command as string[], array: true };
  if (typeof e.command !== "string") return undefined;
  if (e.args === undefined) return { words: [e.command], array: false };
  if (!Array.isArray(e.args) || !e.args.every((w) => typeof w === "string")) return undefined;
  return { words: [e.command, ...(e.args as string[])], array: false };
}

function restWithoutAgent(rest: readonly string[]): string[] {
  const out: string[] = [];
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k]!;
    if (a === "--agent") k++;
    else if (!a.startsWith("--agent=")) out.push(a);
  }
  return out;
}

export function pointEntriesAtThisProgram(o: {
  userHome: string;
  apps: readonly string[];
  cmd: { command: string; args: string[] };
  dryRun?: boolean;
  baobooHome?: string;
  env?: NodeJS.ProcessEnv;
}): PointResult[] {
  const out: PointResult[] = [];
  const mcpAt = o.cmd.args.lastIndexOf("mcp");
  if (mcpAt < 0) throw new Error("this program's command has no mcp part");
  const selfPrefix = [o.cmd.command, ...o.cmd.args.slice(0, mcpAt)];
  for (const id of o.apps) {
    const app = getApp(id);
    if (!app?.config) continue;
    for (const at of knownLocations(app.config.host, {
      baobooHome: o.baobooHome,
      env: o.env,
      home: o.userHome,
    })) {
      const file = at.file;
      const targets: ConfigTarget[] = [app.config, ...projectTargets(app.config, file)];
      for (const t of targets) {
        const where = t === app.config ? file : `${file} (project ${t.key[1]})`;
        try {
          const before = stamp(file);
          const e = readEntryAt(t, file);
          if (e === "unreadable") {
            out.push({
              app: id,
              path: where,
              state: "failed",
              message:
                "the Baoboo part of this file cannot be read; to write it again, run:\n  baoboo setup",
            });
            continue;
          }
          if (!e) {
            if (t === app.config) out.push({ app: id, path: where, state: "no_entry" });
            continue;
          }
          const w = wordsOf(e);
          if (!w) {
            const remote =
              typeof e.url === "string" ||
              typeof e.httpUrl === "string" ||
              typeof e.serverUrl === "string";
            out.push(
              remote
                ? { app: id, path: where, state: "not_stdio" }
                : { app: id, path: where, state: "starts_something_else", fingerprint: sha(e) },
            );
            continue;
          }
          const i = w.words.indexOf("mcp");
          if (i < 1 || !isBaobooProgram(w.words.slice(0, i), selfPrefix)) {
            out.push({ app: id, path: where, state: "starts_something_else", fingerprint: sha(e) });
            continue;
          }
          const want = [...selfPrefix, "mcp", ...restWithoutAgent(w.words.slice(i + 1))];
          if (want.length === w.words.length && want.every((x, k) => x === w.words[k])) {
            out.push({ app: id, path: where, state: "unchanged" });
            continue;
          }
          if (o.dryRun) {
            out.push({ app: id, path: where, state: "rewritten", message: "would be rewritten" });
            continue;
          }
          if (stamp(file) !== before) {
            out.push({
              app: id,
              path: where,
              state: "failed",
              message: "the file changed while it was being read; nothing was written",
            });
            continue;
          }
          const next: Record<string, unknown> = w.array
            ? { ...e, command: want }
            : { ...e, command: want[0], args: want.slice(1) };
          const r = writeEntry(t, restamped(e, next), { at, name: SERVER_NAME });
          const back = readEntryAt(t, file);
          const bw = back && back !== "unreadable" ? wordsOf(back) : undefined;
          if (!bw || bw.words.length !== want.length || bw.words.some((x, k) => x !== want[k])) {
            out.push({
              app: id,
              path: where,
              state: "failed",
              message:
                "the entry read back is not the one written (another program changed the file)",
            });
            continue;
          }
          out.push({
            app: id,
            path: where,
            state: r.changed ? "rewritten" : "unchanged",
            ...(r.backup ? { backup: r.backup } : {}),
          });
        } catch (err) {
          out.push({ app: id, path: where, state: "failed", message: errorMessage(err) });
        }
      }
    }
  }
  return out;
}

const sha = (v: unknown): string =>
  crypto.createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

export function entryFiles(
  userHome: string,
  apps: readonly string[],
  o: { baobooHome?: string; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const out: string[] = [];
  for (const id of apps) {
    const app = getApp(id);
    if (app?.config)
      for (const l of knownLocations(app.config.host, {
        baobooHome: o.baobooHome,
        env: o.env,
        home: userHome,
      }))
        out.push(l.file);
  }
  return [...new Set(out)];
}

export function unregisterTools(o: {
  home: string;
  userHome?: string;
  hosts?: string[];
  env?: NodeJS.ProcessEnv;
}): ToolsResult[] {
  const res: ToolsResult[] = [];
  for (const app of o.hosts ?? [...SHARE_HOSTS]) {
    try {
      const lines: string[] = [];
      disconnectCommand({
        home: o.home,
        app,
        userHome: o.userHome ?? hostContext().home,
        env: o.env,
        out: (l) => lines.push(l),
      });
      const changed = lines.some((l) => l.startsWith("removed from "));
      res.push({
        app,
        ok: true,
        changed,
        message: changed
          ? `Baoboo tools removed from ${TITLE[app] ?? app} (${lines.map((l) => l.replace(/\n/g, "; ")).join("; ")}).`
          : `${TITLE[app] ?? app} had no Baoboo tools to remove.`,
      });
    } catch (e) {
      res.push({ app, ok: false, message: errorMessage(e) });
    }
  }
  return res;
}

export const hostTitle = (app: string): string => TITLE[app] ?? app;
