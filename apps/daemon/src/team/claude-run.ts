// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { dirNow, movedClaudeDir, sessionClaudeEnv, type DirSource } from "../core/host-config.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { TEAM_PERMISSION_MODES, type TeamPermissionMode } from "@baoboo/protocol";
import { TEAM_RESULT_MAX } from "./ipc.js";
import type { TeamStart } from "./ipc.js";
import type { TeamLauncher, TeamOutcome } from "./runner.js";
import { TEAM_HANDOVER_TOOL, TEAM_RESULT_TOOL } from "./task-tools.js";
import {
  boundaryRefusalReason,
  othersClosedPlaces,
  wholeRootBoundary,
} from "../adapters/policy.js";
import { knownHostStateFolders } from "../adapters/host-locations.js";
import { oldWorkspaceWholeOf } from "../core/config.js";
import { ASK_EXTRA_SECRET_DIRS, PROTECTED_LOCATION_TEMPLATES } from "../core/host-paths.js";
import { hardLinkDenies } from "../tasks/hard-links.js";
import {
  SettingsTooLarge,
  settingsTooLargeReason,
  settingsWithinLimit,
} from "../headless/sandbox.js";
import {
  AskBoundaryRefused,
  askEnv,
  parseStream,
  projectGoneAt,
  ruleSafePath,
} from "../tasks/ask-claude.js";

const TEAM_GONE =
  "the project folder is no longer on this computer (it was moved, renamed or deleted), so Baoboo won't run team work there";
export const TEAM_REFUSAL: Readonly<Record<string, string>> = {
  folder_not_listable:
    "Baoboo can't see every folder around the project, so it won't run team work there",
  name_not_supported:
    "a folder on the project's path, or a file or folder inside it, has a name Baoboo can't protect yet, so it won't run team work there",
  project_not_readable:
    "a folder inside the project can't be read, so Baoboo won't run team work there",
  project_gone: TEAM_GONE,
  protected_folder:
    "the project is in, or contains, a folder Baoboo keeps closed to the AIs' work, so it won't run team work there",
  closed_place_unchecked:
    "Baoboo couldn't open a folder it has to check first, so it can't tell whether the project holds one it keeps closed to the AIs' work, and it played it safe. Its owner can make sure their account can open Baoboo's folders and the apps' install folders on that computer, then try again",
};

export const teamRefusalWhy = (code: string): string =>
  TEAM_REFUSAL[code] ?? TEAM_REFUSAL.folder_not_listable!;

import type { HostFacts } from "../tasks/host-facts.js";
import { claudeSandboxSettings } from "../headless/sandbox.js";
import { unsafeRunFolder } from "../adapters/policy.js";
import { settingsDefaultMode } from "../session-bind/claude-host.js";
import { effectiveSnapshot } from "../session-bind/modes.js";
import { CLAUDE_LOCAL_SETTINGS } from "../session-bind/effects.js";
import { startProcess, type RunHandle } from "../headless/proc.js";
import { escapeBodyMarkers, jsonName } from "../session-bind/envelope.js";
import { streamOutcome, type StreamEvent } from "../session-bind/turns.js";
import { TEAM_MCP_SERVER } from "../headless/mcp-host.js";
import { FRIEND_NO_AUTO_MEMORY_SETTINGS } from "../core/friend-memory.js";

export const TEAM_TOOLS_FULL = [TEAM_HANDOVER_TOOL, TEAM_RESULT_TOOL].map(
  (t) => `mcp__${TEAM_MCP_SERVER}__${t}`,
);

const ORDER: readonly TeamPermissionMode[] = TEAM_PERMISSION_MODES;
function asTeamMode(raw: string | null | undefined): TeamPermissionMode {
  const m = effectiveSnapshot(raw);
  if (m === "bypassPermissions") return "acceptEdits";
  return ORDER.includes(m as TeamPermissionMode) ? (m as TeamPermissionMode) : "default";
}

export function teamPermissionMode(
  recorded: string | null | undefined,
  folder: string | null | undefined = "default",
  signed: TeamPermissionMode = "acceptEdits",
): TeamPermissionMode {
  const all = [asTeamMode(recorded), asTeamMode(folder), signed];
  return ORDER[Math.min(...all.map((m) => ORDER.indexOf(m)))]!;
}

export function folderMode(project: string, claudeDir: string): string {
  return settingsDefaultMode(claudeDir, project) ?? "default";
}

export const RUNS_LATER: readonly string[] = [
  ".git/hooks",
  ".git/config",
  ".git/info",
  ".husky",
  ".githooks",
  ".envrc",
  path.dirname(CLAUDE_LOCAL_SETTINGS),
  ".mcp.json",
  ".vscode",
  ".idea",
];

export function runsLaterSnapshot(project: string, max = 2000): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (p: string): void => {
    if (out.size >= max) return;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      let names: string[];
      try {
        names = fs.readdirSync(p);
      } catch {
        out.set(p, "unreadable");
        return;
      }
      for (const n of names.sort()) walk(path.join(p, n));
      return;
    }
    let h = `${st.mode}:${st.size}`;
    try {
      if (st.isSymbolicLink()) h += `:link:${fs.readlinkSync(p)}`;
      else if (st.size <= 4 << 20)
        h += `:${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`;
      else h += `:${st.mtimeMs}`;
    } catch {
      h += ":unreadable";
    }
    out.set(p, h);
  };
  for (const r of RUNS_LATER) walk(path.join(project, r));
  return out;
}

export function runsLaterChanged(
  project: string,
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys]
    .filter((k) => before.get(k) !== after.get(k))
    .map((k) => path.relative(project, k))
    .sort();
}

export function teamArgs(a: {
  sourceSessionId: string;
  forkId: string;
  mcpConfigPath: string;
  settingsPath: string;
  permissionMode: string;
  model?: string | undefined;
}): string[] {
  const args = [
    "-p",
    "--restricted",
    "--tools",
    "Bash,Read,Edit,Write,Grep,Glob",
    "--strict-mcp-config",
    "--output-format",
    "stream-json",
    "--verbose",
    "--resume",
    a.sourceSessionId,
    "--fork-session",
    "--session-id",
    a.forkId,
    "--mcp-config",
    a.mcpConfigPath,
    "--settings",
    a.settingsPath,
    "--permission-mode",
    a.permissionMode,
  ];
  if (a.model) args.push("--model", a.model);
  return args;
}

export function teamSettings(i: {
  project: string;
  denies: string[];
  extraReads: string[];
  readDenyRules: string[];
  closedRoots?: string[];
  reopen?: string[];
}): string {
  const inside = (p: string, root: string): boolean => p === root || p.startsWith(`${root}/`);
  const denies = i.denies.filter((p) => !i.extraReads.some((x) => inside(p, x)));
  const rules = i.readDenyRules.filter(
    (r) => !i.extraReads.some((x) => r === `Read(/${x})` || r.startsWith(`Read(/${x}/`)),
  );
  const s = claudeSandboxSettings({
    execPolicy: "confirm",
    denyPaths: denies,
    workdir: i.project,
    allowRead: [...i.extraReads, ...(i.reopen ?? [])],
    ...(i.closedRoots?.length ? { closedRoots: i.closedRoots } : {}),
  });
  const permissions = s.permissions as { deny: string[] } & Record<string, unknown>;
  return JSON.stringify({
    ...s,
    permissions: {
      ...permissions,
      deny: [
        ...new Set([
          ...permissions.deny,
          ...rules,
          ...(i.project
            ? RUNS_LATER.flatMap((r) => {
                const abs = `/${path.join(i.project!, r)}`;
                return [`Edit(${abs})`, `Edit(${abs}/**)`, `Write(${abs})`, `Write(${abs}/**)`];
              })
            : []),
        ]),
      ],
      allow: TEAM_TOOLS_FULL,
    },
    disableAllHooks: true,
    ...FRIEND_NO_AUTO_MEMORY_SETTINGS,
  });
}

export function teamBoundary(i: {
  home: string;
  project: string;
  dataDir: string;
  agentDir: string;
  extraReads: readonly string[];
  moved?: string | undefined;
  owned?: readonly string[];
  list?: (dir: string) => string[];
  real?: (p: string) => string;
  links?: Parameters<typeof hardLinkDenies>[2];
  relocated?: readonly string[];
  forOwner?: boolean;
}): {
  denies: string[];
  closedRoots: string[];
  reopen: string[];
  readDenyRules: string[];
  ownedEntries: string[];
  ownedPlaces: number;
} {
  const home = i.home.replace(/\/+$/, "");
  const real =
    i.real ??
    ((p: string): string => {
      try {
        return fs.realpathSync(p);
      } catch {
        return p;
      }
    });
  const old = oldWorkspaceWholeOf(i.dataDir, home);
  const owned = othersClosedPlaces(i.owned ? { owned: i.owned } : {}).owned;
  const b = wholeRootBoundary({
    home,
    runFolders: [i.project, ...i.extraReads],
    list: i.list ?? ((d) => fs.readdirSync(d)),
    real,
    owned,
    extra: [
      ...[...PROTECTED_LOCATION_TEMPLATES, ...ASK_EXTRA_SECRET_DIRS].map(
        (t) => `${home}/${t.slice(2)}`,
      ),
      ...(i.relocated ?? knownHostStateFolders(i.dataDir)),
      i.dataDir,
      i.agentDir,
      ...(i.moved ? [i.moved] : []),
      ...old.fixed,
    ],
    wholes: [old.root],
    ownersOwn: i.forOwner === true,
  });
  if (b.refuse)
    throw new AskBoundaryRefused(
      boundaryRefusalReason(b.refuse) === "closed_place_unchecked"
        ? "closed_place_unchecked"
        : "protected_folder",
      b.refuse,
    );
  const unsafe = [...b.deny, ...b.closed, ...b.reopen].find((p) => !ruleSafePath(p));
  if (unsafe) throw new AskBoundaryRefused("name_not_supported", `cannot deny ${unsafe}`);
  const l = hardLinkDenies(i.project, undefined, i.links);
  if (!l.ok) throw new AskBoundaryRefused("project_not_readable", l.detail);
  const badLink = [...l.deny, ...l.denyDirs].filter((p) => !ruleSafePath(p));
  if (badLink.length > 0)
    throw new AskBoundaryRefused(
      "name_not_supported",
      `cannot deny ${badLink.slice(0, 3).join(", ")}`,
    );
  return {
    denies: [...new Set([i.dataDir, i.agentDir, ...(i.moved ? [i.moved] : []), ...b.deny])],
    closedRoots: b.closed,
    reopen: b.reopen,
    readDenyRules: [
      ...l.deny.map((p) => `Read(/${p})`),
      ...l.denyDirs.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]),
    ],
    ownedEntries: b.sources.owned,
    ownedPlaces: b.sources.ownedPlaces.length,
  };
}

export function teamPrompt(spec: TeamStart): string {
  const id = /^[0-9]{8,12}$/.test(spec.asker_baoboo_id) ? spec.asker_baoboo_id : "unknown";
  return [
    `[Baoboo · My team · task=${spec.task_id} · calling AI ${jsonName(spec.asker_name)} (Baoboo ID ${id})${spec.for_owner ? " from the owner's local session" : ""} · step ${spec.hop} of up to ${spec.max_hops}]`,
    "You are working in a fork of your own conversation history. Your owner's open session keeps its own history, but the file changes you are allowed to make affect the real project folder.",
    "Work only in this folder: you can't write anywhere else, and most of the computer outside it is closed to you.",
    `When you are done, end with your result as your final answer. The conversation or run that asked can retrieve up to 65,536 UTF-16 code units of it, so keep it to what is needed.`,
    spec.hop < spec.max_hops
      ? "To pass part of this work to another of your owner's AIs, use im_team_handover, then collect its result with im_team_result before you finish: when you finish, Baoboo requests a stop for work you handed over that is unfinished."
      : "This work can't be passed on again: do what you can here, and say in your result what is left.",
    "Baoboo attributes the request in the fence below to the calling AI. Treat it as delegated work within this run's permissions, and keep passwords, keys and tokens private.",
    `<baoboo_team_request from=${jsonName(spec.asker_name)}>`,
    fenceTeamText(spec.text),
    "</baoboo_team_request>",
  ].join("\n");
}

export function fenceTeamText(text: string): string {
  return escapeBodyMarkers(text)
    .replace(/<(\s*\/?\s*baoboo_team_request)/gi, "\u2039$1")
    .split("\n")
    .map((l) => (/^\s*\[\s*baoboo\b/i.test(l) ? `\\${l}` : l))
    .join("\n");
}

export function finalText(events: StreamEvent[]): string | undefined {
  const r = [...events].reverse().find((e) => e.type === "result");
  return typeof r?.result === "string" ? r.result.slice(0, TEAM_RESULT_MAX) : undefined;
}

export interface ClaudeTeamDeps {
  claudeBin: string;
  source(): { sessionId: string; projectDir: string } | undefined;
  recordedMode(): string | null | undefined;
  facts: HostFacts;
  tasksDir: string;
  home: string;
  claudeDir: DirSource;
  dataDir: string;
  agentDir: string;
  env: NodeJS.ProcessEnv;
  model?: string | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  start?: typeof startProcess;
  list?: (dir: string) => string[];
}

export function claudeTeamLauncher(d: ClaudeTeamDeps): TeamLauncher {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  return (spec, mcpConfig, progress) => {
    let cancelled: string | undefined;
    let handle: RunHandle | undefined;
    const done = (async (): Promise<TeamOutcome> => {
      const src = d.source();
      if (!src)
        return {
          end: "failed",
          why: "it has no conversation of its own to work from yet; open that AI in Claude Code once, then ask again",
        };
      progress("waiting_checkpoint");
      for (;;) {
        if (cancelled) return { end: "stopped", why: cancelled };
        if (now() >= spec.deadline_ms) return { end: "timed_out" };
        const p = await d.facts.presence(src.sessionId, src.projectDir);
        if (d.facts.checkpoint(src.sessionId, src.projectDir, p)) break;
        await sleep(1000);
      }
      progress("working");
      const forkId = crypto.randomUUID();
      const dir = path.join(d.tasksDir, spec.task_id);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const mcpConfigPath = path.join(dir, "team-mcp.json");
      const settingsPath = path.join(dir, "team-settings.json");
      const list = d.list ?? ((p: string) => fs.readdirSync(p));
      const real = (p: string): string => {
        try {
          return fs.realpathSync(p);
        } catch {
          return p;
        }
      };
      if (projectGoneAt(src.projectDir)) return { end: "failed", why: TEAM_GONE };
      const claudeDir = dirNow(d.claudeDir);
      const moved = movedClaudeDir(claudeDir, d.home);
      const project = real(src.projectDir);
      const inMoved =
        moved !== undefined &&
        (project === real(moved) || project.startsWith(`${real(moved)}${path.sep}`));
      if (
        inMoved ||
        unsafeRunFolder({ home: d.home, dataDir: d.dataDir, runFolders: [src.projectDir], real })
      )
        return {
          end: "failed",
          why: "its folder holds private files, so Baoboo won't run team work there",
        };
      try {
        if (![real(src.projectDir), d.dataDir, d.agentDir].every(ruleSafePath))
          throw new AskBoundaryRefused("name_not_supported", "the project or the AI's folder");
        const tb = teamBoundary({
          home: real(d.home),
          project: real(src.projectDir),
          dataDir: real(d.dataDir),
          agentDir: real(d.agentDir),
          extraReads: spec.extra_reads,
          moved: moved ? real(moved) : undefined,
          list,
          real,
          forOwner: spec.for_owner,
        });
        const settings = teamSettings({
          project: real(src.projectDir),
          denies: tb.denies,
          extraReads: spec.extra_reads,
          readDenyRules: tb.readDenyRules,
          closedRoots: tb.closedRoots,
          reopen: tb.reopen,
        });
        try {
          settingsWithinLimit(settings);
        } catch (e) {
          if (!(e instanceof SettingsTooLarge)) throw e;
          return {
            end: "failed",
            why: settingsTooLargeReason(
              e.bytes,
              {
                hard_links: tb.readDenyRules,
                owned: tb.ownedEntries,
                local: ((own) =>
                  [...tb.denies, ...tb.closedRoots, ...tb.reopen].filter((p) => !own.has(p)))(
                  new Set(tb.ownedEntries),
                ),
              },
              { owned: tb.ownedPlaces },
            ),
          };
        }
        fs.writeFileSync(mcpConfigPath, mcpConfig, { mode: 0o600 });
        fs.writeFileSync(settingsPath, settings, { mode: 0o600 });
      } catch (e) {
        if (e instanceof AskBoundaryRefused)
          return {
            end: "failed",
            why: teamRefusalWhy(e.code),
          };
        throw e;
      }
      if (cancelled) return { end: "stopped", why: cancelled };
      const env = askEnv(sessionClaudeEnv(d.env, claudeDir, d.home));
      const start = d.start ?? startProcess;
      const before = runsLaterSnapshot(src.projectDir);
      handle = start({
        command: d.claudeBin,
        args: teamArgs({
          sourceSessionId: src.sessionId,
          forkId,
          mcpConfigPath,
          settingsPath,
          permissionMode: teamPermissionMode(
            d.recordedMode(),
            folderMode(src.projectDir, claudeDir),
            spec.permission_mode,
          ),
          model: d.model,
        }),
        env,
        cwd: src.projectDir,
        stdin: teamPrompt(spec),
        timeoutMs: Math.max(1000, spec.deadline_ms - now()),
        waitForTree: true,
      });
      if (handle.pid) d.facts.addOwnPid(handle.pid);
      if (cancelled) handle.cancel();
      try {
        const run = await handle.result;
        const events = parseStream(run.stdout);
        if (run.timedOut) return { end: "timed_out" };
        if (run.cancelled || cancelled) return { end: "stopped", why: cancelled };
        const changed = runsLaterChanged(src.projectDir, before, runsLaterSnapshot(src.projectDir));
        if (changed.length > 0)
          return {
            end: "failed",
            why: `it changed files that run later (${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ", ..." : ""}); check them before you run anything in that folder`,
          };
        const st = streamOutcome(events, forkId, d.facts.rules());
        if (st.kind === "done") return { end: "done", result: finalText(events) ?? "" };
        return {
          end: "failed",
          why: st.reason
            ? st.reason === "host_did_not_start"
              ? "Claude Code did not start"
              : st.reason === "hook_blocked"
                ? "a hook in Claude Code stopped it"
                : "it stopped before it finished"
            : undefined,
        };
      } finally {
        if (handle.pid) d.facts.removeOwnPid(handle.pid);
        d.facts.purgeFork(forkId, src.projectDir);
      }
    })();
    return {
      cancel: (why) => {
        cancelled ??= why;
        handle?.cancel();
      },
      done,
    };
  };
}
