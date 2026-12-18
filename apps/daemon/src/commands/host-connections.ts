// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { whichExecutable } from "../core/host-paths.js";
import { getApp } from "../adapters/apps/index.js";
import { hostTitle } from "./tools.js";
import { entryPresent, readEntryAt } from "../adapters/connect.js";
import type { ConfigTarget } from "../adapters/apps/types.js";
import {
  ENTRY_ID_ENV,
  HOST_FILE_ENV,
  entryLaunchId,
  knownLocations,
  lastSeen,
} from "../adapters/host-locations.js";
import {
  canonicalPath,
  locateHostConfig,
  sameLocation,
  type HostLocation,
} from "../core/host-config.js";

export type ConnectionState =
  | "connected"
  | "set_up"
  | "set_up_not_in_this_session"
  | "not_connected"
  | "not_ours"
  | "program_missing"
  | "unknown";

export interface HostConnection {
  app: string;
  title: string;
  location: HostLocation;
  state: ConnectionState;
  started?: string;
  thisSession: boolean;
}

export function currentHostSession(
  env: NodeJS.ProcessEnv,
): { app: "claude-code" | "codex"; session?: string } | undefined {
  if (env.CLAUDE_CODE_SESSION_ID || env.CLAUDECODE)
    return {
      app: "claude-code",
      ...(env.CLAUDE_CODE_SESSION_ID ? { session: env.CLAUDE_CODE_SESSION_ID } : {}),
    };
  if (env.CODEX_THREAD_ID) return { app: "codex", session: env.CODEX_THREAD_ID };
  return undefined;
}

export function hostConnections(o: {
  baobooHome: string;
  env: NodeJS.ProcessEnv;
  home: string;
  cwd?: string;
  apps?: readonly string[];
}): HostConnection[] {
  const out: HostConnection[] = [];
  const inSession = currentHostSession(o.env);
  for (const id of o.apps ?? ["claude-code", "codex"]) {
    const app = getApp(id);
    if (!app?.config) continue;
    const t = app.config;
    const sessionLoc =
      inSession?.app === id
        ? locateHostConfig(t.host, { env: o.env, home: o.home, cwd: o.cwd })
        : undefined;
    for (const location of knownLocations(t.host, {
      baobooHome: o.baobooHome,
      env: o.env,
      home: o.home,
      cwd: o.cwd,
    })) {
      const thisSession = !!sessionLoc && sameLocation(sessionLoc, location);
      const present = entryPresent(t, location.file);
      const id0 = present === true ? ownEntryId(t, location) : undefined;
      let state: ConnectionState;
      const started = id0 ? lastSeen(o.baobooHome, location, undefined, id0) : undefined;
      if (present === "unreadable") state = "unknown";
      else if (!present) state = "not_connected";
      else if (!id0) state = "not_ours";
      else if (missingProgram(t, location, o.env)) state = "program_missing";
      else if (thisSession && inSession?.session && id === "claude-code")
        state = lastSeen(o.baobooHome, location, inSession.session, id0)
          ? "connected"
          : "set_up_not_in_this_session";
      else state = started ? "connected" : "set_up";
      out.push({
        app: id,
        title: hostTitle(id),
        location,
        state,
        ...(started ? { started } : {}),
        thisSession,
      });
    }
  }
  return out;
}

export function shellQuoteFolder(d: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(d) ? d : `'${d.replace(/'/g, "'\\''")}'`;
}

export function connectCommandFor(c: Pick<HostConnection, "app" | "location">): string {
  const d = c.location.dir;
  if (!d)
    return c.location.variable
      ? `env -u ${c.location.variable} baoboo connect ${c.app}`
      : `baoboo connect ${c.app}`;
  return `baoboo connect ${c.app} --config-dir ${shellQuoteFolder(d)}`;
}

function ownEntryId(t: ConfigTarget, location: HostLocation): string | undefined {
  const e = readEntryAt(t, location.file);
  if (!e || e === "unreadable") return undefined;
  const env = e.env as Record<string, unknown> | undefined;
  if (!Array.isArray(e.args) || !(e.args as unknown[]).includes("mcp") || !env) return undefined;
  const named = env[HOST_FILE_ENV];
  const id = env[ENTRY_ID_ENV];
  if (typeof named !== "string" || typeof id !== "string") return undefined;
  if (canonicalPath(named) !== canonicalPath(location.file)) return undefined;
  return entryLaunchId({ command: e.command, args: e.args, env }) === id ? id : undefined;
}

export function missingProgram(
  t: ConfigTarget,
  location: HostLocation,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const e = readEntryAt(t, location.file);
  if (!e || e === "unreadable") return undefined;
  const words: string[] = Array.isArray(e.command)
    ? (e.command as unknown[]).filter((w): w is string => typeof w === "string")
    : typeof e.command === "string"
      ? [
          e.command,
          ...(Array.isArray(e.args)
            ? (e.args as unknown[]).filter((w): w is string => typeof w === "string")
            : []),
        ]
      : [];
  if (words.length === 0) return undefined;
  const cmd = words[0]!;
  const runnable = (f: string): boolean => {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (cmd.includes("/") ? !runnable(cmd) : !whichExecutable(cmd, env)) return cmd;
  const mcpAt = words.indexOf("mcp");
  for (const w of words.slice(1, mcpAt < 0 ? 1 : mcpAt))
    if (path.isAbsolute(w) && !fs.existsSync(w)) return w;
  return undefined;
}

const STATE_TEXT: Record<ConnectionState, string> = {
  connected: "connected here",
  set_up:
    "set up here; no conversation has started Baoboo's tools from it yet (open a new conversation)",
  set_up_not_in_this_session:
    "set up here, but this conversation did not start Baoboo's tools: start a new conversation",
  not_connected: "Baoboo isn't set up here",
  program_missing:
    "set up here, but the Baoboo program it starts is missing (deleted or moved), so it can't connect",
  not_ours:
    'has a "baoboo" entry from an earlier Baoboo or added by hand, so it is not counted as connected',
  unknown:
    "could not be read, so Baoboo can't tell if it's connected. Check that you can open this file",
};

export function connectionLines(cs: readonly HostConnection[]): string[] {
  const lines: string[] = [];
  for (const c of cs) {
    const fix =
      !c.thisSession &&
      (c.state === "program_missing" ||
        c.state === "not_ours" ||
        c.state === "unknown" ||
        c.state === "not_connected")
        ? c.state === "not_connected"
          ? `. To connect this location, run: ${connectCommandFor(c)}`
          : `. To fix it, run: ${connectCommandFor(c)}`
        : "";
    lines.push(
      `${c.title}: ${c.location.file}: ${STATE_TEXT[c.state]}${c.thisSession ? " (this conversation)" : ""}${fix}`,
    );
  }
  const hint = sessionHint(cs);
  if (hint) lines.push(hint);
  return lines;
}

export function sessionHint(cs: readonly HostConnection[]): string | undefined {
  const c = cs.find((x) => x.thisSession);
  if (
    !c ||
    c.state === "connected" ||
    c.state === "set_up" ||
    c.state === "set_up_not_in_this_session"
  )
    return undefined;
  return `This ${c.title} conversation uses ${c.location.file}, which ${c.state === "unknown" ? "Baoboo could not read" : "is not connected to Baoboo"}. To connect it, run: ${connectCommandFor(c)}`;
}

export function otherLocationLines(o: {
  baobooHome: string;
  env: NodeJS.ProcessEnv;
  home: string;
  apps: readonly string[];
  written: readonly string[];
}): string[] {
  const out: string[] = [];
  for (const c of hostConnections({
    baobooHome: o.baobooHome,
    env: o.env,
    home: o.home,
    apps: o.apps,
  }))
    if (
      !o.written.includes(c.location.file) &&
      (c.state === "not_connected" ||
        c.state === "unknown" ||
        c.state === "not_ours" ||
        c.state === "program_missing")
    )
      out.push(
        `${c.title} also has settings at ${c.location.file}; Baoboo did not change them. If you use them, run: ${connectCommandFor(c)}`,
      );
  return out;
}
