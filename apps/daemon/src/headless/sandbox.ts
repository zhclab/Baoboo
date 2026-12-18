// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ruleSafePath, tlsReopen } from "../adapters/policy.js";
import fs from "node:fs";
import type { HeadlessCli } from "../core/config.js";

export type ExecPolicy = "allow" | "confirm" | "readonly";

export type SandboxKind = "none" | "claude-builtin" | "seatbelt" | "bwrap";

export interface FsPlan {
  home: string;
  writable: string[];
  readOnly: string[];
  readOnlyFiles: string[];
  deny: string[];
}

export const HARMLESS_DOTFILES = [
  ".gitconfig",
  ".gitignore_global",
  ".gitattributes",
  ".config/git/config",
  ".config/git/ignore",
  ".config/git/attributes",
  ".editorconfig",
  ".inputrc",
] as const;


const SEATBELT_READ_DENY_ROOTS = [
  "/Users",
  "/Volumes",
  "/private/tmp",
  "/private/var/folders",
] as const;

export function hiddenProgram(deny: readonly string[], program: string): string | undefined {
  const within = (p: string, d: string): boolean => {
    const a = p.replace(/\/+$/, "") || "/";
    const b = d.replace(/\/+$/, "") || "/";
    return a === b || a.startsWith(b === "/" ? "/" : `${b}/`);
  };
  return deny.find((d) => within(program, d));
}

export interface SeatbeltShape {
  rw: number;
  ro: number;
  files: number;
  deny: number;
  denyRoots?: number;
  loopbackPort?: number;
  closeAppLaunch?: boolean;
  closeReadProxies?: boolean;
  redenyRoots?: boolean;
  reopen?: number;
  reopenFiles?: number;
  fixedDeny?: number;
  fixedAllow?: number;
}

export function seatbeltProfile(shape: SeatbeltShape): string {
  const params = (prefix: string, n: number, form: "subpath" | "literal"): string[] =>
    Array.from({ length: n }, (_, i) => `(${form} (param "${prefix}${i}"))`);
  const rw = params("RW", shape.rw, "subpath");
  const ro = params("RO", shape.ro, "subpath");
  const files = params("FILE", shape.files, "literal");
  const deny = params("DENY", shape.deny, "subpath");
  const denyRoots = SEATBELT_READ_DENY_ROOTS.map((r) => `(subpath "${r}")`);
  const extraRoots = params("DROOT", shape.denyRoots ?? 0, "subpath");
  const rule = (op: string, ...parts: string[][]): string => `(${op} ${parts.flat().join(" ")})`;
  const lines = [
    ";; Baoboo headless sandbox: writes only to the allow-list; no reads of $HOME except the allow-list.",
    "(version 1)",
    "(allow default)",
    '(deny file-write* (subpath "/"))',
    rule(
      "allow file-write*",
      rw,
      ['(literal "/dev/null")', '(literal "/dev/tty")', '(literal "/dev/dtracehelper")'],
      ['(regex #"^/dev/ttys[0-9]+$")'],
    ),
    rule("deny file-read*", ['(subpath (param "HOME"))'], denyRoots, extraRoots),
    rule("allow file-read*", rw, ro, files),
    rule("allow file-read-metadata", ['(subpath (param "HOME"))'], denyRoots, extraRoots),
  ];
  if (shape.redenyRoots && extraRoots.length > 0) lines.push(rule("deny file-read*", extraRoots));
  if (shape.reopen) lines.push(rule("allow file-read*", params("REOPEN", shape.reopen, "subpath")));
  if (shape.reopenFiles)
    lines.push(rule("allow file-read*", params("REFILE", shape.reopenFiles, "literal")));
  if (shape.fixedDeny)
    lines.push(rule("deny file-read*", params("FIX", shape.fixedDeny, "subpath")));
  if (shape.fixedAllow)
    lines.push(rule("allow file-read*", params("FIXOK", shape.fixedAllow, "literal")));
  if (shape.deny > 0) lines.push(rule("deny file-read* file-write*", deny));
  if (shape.loopbackPort !== undefined) {
    const port = shape.loopbackPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("bad loopback port");
    lines.push(
      "(deny network-outbound)",
      `(allow network-outbound (remote ip "localhost:${port}"))`,
    );
  }
  if (shape.closeAppLaunch)
    lines.push(
      '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name-regex #"^com\\.apple\\.lsd\\."))',
      "(deny appleevent-send)",
    );
  if (shape.closeReadProxies)
    lines.push(
      "(deny user-preference-read)",
      '(deny mach-lookup (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent"))',
      '(deny process-exec (literal "/bin/launchctl"))',
      "(deny process-info*)",
      "(allow process-info* (target self))",
      '(deny mach-lookup (global-name "com.apple.system.opendirectoryd.api"))',
    );
  return lines.join("\n") + "\n";
}

export interface SeatbeltExtras {
  denyRoots?: readonly string[];
  loopbackPort?: number;
  closeAppLaunch?: boolean;
  closeReadProxies?: boolean;
  redenyRoots?: boolean;
  reopen?: readonly string[];
  reopenFiles?: readonly string[];
  fixedDeny?: readonly string[];
  fixedAllow?: readonly string[];
}

export function seatbeltArgv(
  plan: FsPlan,
  command: string,
  args: string[],
  extras: SeatbeltExtras = {},
): string[] {
  const defs: string[] = [`HOME=${plan.home}`];
  plan.writable.forEach((p, i) => defs.push(`RW${i}=${p}`));
  plan.readOnly.forEach((p, i) => defs.push(`RO${i}=${p}`));
  plan.readOnlyFiles.forEach((p, i) => defs.push(`FILE${i}=${p}`));
  plan.deny.forEach((p, i) => defs.push(`DENY${i}=${p}`));
  (extras.denyRoots ?? []).forEach((p, i) => defs.push(`DROOT${i}=${p}`));
  (extras.reopen ?? []).forEach((p, i) => defs.push(`REOPEN${i}=${p}`));
  (extras.reopenFiles ?? []).forEach((p, i) => defs.push(`REFILE${i}=${p}`));
  (extras.fixedDeny ?? []).forEach((p, i) => defs.push(`FIX${i}=${p}`));
  (extras.fixedAllow ?? []).forEach((p, i) => defs.push(`FIXOK${i}=${p}`));
  const profile = seatbeltProfile({
    rw: plan.writable.length,
    ro: plan.readOnly.length,
    files: plan.readOnlyFiles.length,
    deny: plan.deny.length,
    ...(extras.denyRoots?.length ? { denyRoots: extras.denyRoots.length } : {}),
    ...(extras.loopbackPort !== undefined ? { loopbackPort: extras.loopbackPort } : {}),
    ...(extras.closeAppLaunch ? { closeAppLaunch: true } : {}),
    ...(extras.closeReadProxies ? { closeReadProxies: true } : {}),
    ...(extras.redenyRoots ? { redenyRoots: true } : {}),
    ...(extras.reopen?.length ? { reopen: extras.reopen.length } : {}),
    ...(extras.reopenFiles?.length ? { reopenFiles: extras.reopenFiles.length } : {}),
    ...(extras.fixedDeny?.length ? { fixedDeny: extras.fixedDeny.length } : {}),
    ...(extras.fixedAllow?.length ? { fixedAllow: extras.fixedAllow.length } : {}),
  });
  return ["-p", profile, ...defs.flatMap((d) => ["-D", d]), command, ...args];
}


export interface BwrapPlan extends FsPlan {
  maskDirs: string[];
}

export function bwrapArgv(plan: BwrapPlan, command: string, args: string[]): string[] {
  const out: string[] = [
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ];
  for (const d of [...plan.maskDirs, plan.home]) out.push("--tmpfs", d);
  for (const d of plan.readOnly) out.push("--ro-bind-try", d, d);
  for (const f of plan.readOnlyFiles) out.push("--ro-bind-try", f, f);
  for (const d of plan.writable) out.push("--bind", d, d);
  for (const d of plan.deny) out.push("--tmpfs", d);
  return [...out, "--", command, ...args];
}


export interface ClaudeSettingsInput {
  execPolicy: ExecPolicy;
  denyPaths: string[];
  workdir: string;
  allowRead?: string[];
  mainShape?: boolean;
  extraDenyRules?: readonly string[];
  closedRoots?: string[];
  tlsFiles?: readonly string[];
}

export const CLAUDE_SETTINGS_MAX_BYTES = 1024 * 1024;

export class SettingsTooLarge extends Error {
  constructor(readonly bytes: number) {
    super(
      `this run's safety settings came to ${bytes} bytes, over Baoboo's limit of ${CLAUDE_SETTINGS_MAX_BYTES} bytes, so it was not started`,
    );
    this.name = "SettingsTooLarge";
  }
}

export type SettingsSource = "server" | "owned" | "hard_links" | "local";

const SOURCE_TEXT: Record<SettingsSource, { what: string; remedy: string }> = {
  server: {
    what: "the folders set to stay private in this AI's server settings",
    remedy: "Email info@heybaoboo.com so the team can look.",
  },
  owned: {
    what: "folders your account owns in the system places (/opt, /usr/local, /Library, /Applications, /private)",
    remedy:
      "Check which folders in those places your account owns; ask whoever manages this Mac to take back the ones you don't need.",
  },
  hard_links: {
    what: "files in the project folder that have more than one name (hard links)",
    remedy: "Share a smaller folder with fewer linked files.",
  },
  local: {
    what: "places on this computer Baoboo keeps private",
    remedy: "Email info@heybaoboo.com so the team can look.",
  },
};

export function settingsTooLargeReason(
  bytes: number,
  sources: Partial<Record<SettingsSource, readonly string[]>>,
  counts: Partial<Record<SettingsSource, number>> = {},
): string {
  const ranked = (Object.entries(sources) as [SettingsSource, readonly string[]][])
    .map(
      ([k, v]) =>
        [
          k,
          counts[k] ?? v.length,
          v.reduce((n, x) => n + Buffer.byteLength(x, "utf8"), 0),
        ] as const,
    )
    .sort((a, b) => b[2] - a[2]);
  const top = ranked[0] && ranked[0][1] > 0 ? ranked[0] : (["local", 0, 0] as const);
  const t = SOURCE_TEXT[top[0]];
  return (
    `not started: this run's list of private places came to ${bytes} bytes, over Baoboo's limit of ${CLAUDE_SETTINGS_MAX_BYTES} ` +
    `bytes for the AI's app settings. The largest part is ${t.what}` +
    (top[1] > 0 ? ` (${top[1]} entries)` : "") +
    `. ${t.remedy}`
  );
}

export function settingsWithinLimit(json: string): string {
  const bytes = Buffer.byteLength(json, "utf8");
  if (bytes > CLAUDE_SETTINGS_MAX_BYTES) throw new SettingsTooLarge(bytes);
  return json;
}

export interface ClaudeSettings {
  disableAllHooks: true;
  sandbox: {
    enabled: true;
    allowUnsandboxedCommands: false;
    failIfUnavailable: true;
    autoAllowBashIfSandboxed: boolean;
    filesystem: { denyRead: string[]; allowRead: string[] };
  };
  permissions: {
    blockReadsOutsideWorkingDirectories: true;
    blockWritesOutsideWorkingDirectories: true;
    deny: string[];
  };
}

export function absoluteReads(ps: readonly string[]): string[] {
  for (const p of ps)
    if (!p.startsWith("/") || p === "/" || p.split("/").some((x) => x === "." || x === ".."))
      throw new Error(`a sandbox read path must be absolute: ${JSON.stringify(p)}`);
  return [...ps];
}

export function claudeSandboxSettings(i: ClaudeSettingsInput): ClaudeSettings | MainClaudeSettings {
  const paths = [...new Set(i.denyPaths.map((p) => p.replace(/\/+$/, "")))];
  const bad = paths.find((p) => !ruleSafePath(p));
  if (bad) throw new Error(`a deny path cannot be written as a rule: ${bad}`);
  const rule = (p: string): string => (p.startsWith("/") ? `/${p}` : p);
  const isFile = (p: string): boolean => {
    try {
      return p.startsWith("/") && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const deny = [
    ...paths.flatMap((p) => {
      const r = isFile(p) ? rule(p) : `${rule(p)}/**`;
      return [`Read(${r})`, `Edit(${r})`];
    }),
    ...(i.extraDenyRules ?? []),
  ];
  const sandbox = {
    enabled: true as const,
    allowUnsandboxedCommands: false as const,
    failIfUnavailable: true as const,
    autoAllowBashIfSandboxed: i.execPolicy !== "confirm",
  };
  if (i.mainShape)
    return {
      disableAllHooks: true,
      sandbox,
      permissions: { blockReadsOutsideWorkingDirectories: true, deny },
    };
  const denyRead = [...new Set([...paths, ...closedRoots(i.closedRoots)])];
  return {
    disableAllHooks: true,
    sandbox: {
      ...sandbox,
      filesystem: {
        denyRead,
        allowRead: absoluteReads([
          ...new Set([i.workdir, ...(i.allowRead ?? []), ...tlsReopen(denyRead, i.tlsFiles)]),
        ]),
      },
    },
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      deny,
    },
  };
}

function closedRoots(ps: readonly string[] | undefined): string[] {
  const out = absoluteReads((ps ?? []).map((p) => (p.length > 1 ? p.replace(/\/+$/, "") : p)));
  const bad = out.find((p) => !ruleSafePath(p));
  if (bad) throw new Error(`a deny path cannot be written as a rule: ${bad}`);
  return out;
}

export interface MainClaudeSettings {
  disableAllHooks: true;
  sandbox: Omit<ClaudeSettings["sandbox"], "filesystem">;
  permissions: { blockReadsOutsideWorkingDirectories: true; deny: string[] };
}

export function claudePermissionMode(execPolicy: ExecPolicy): "acceptEdits" | "default" {
  return execPolicy === "allow" ? "acceptEdits" : "default";
}


export interface SandboxAvailability {
  platform: NodeJS.Platform;
  seatbelt: boolean;
  bwrap: boolean;
}

export interface SandboxDecision {
  kind: SandboxKind;
  effectiveExecPolicy: ExecPolicy;
  degraded?: string;
  refuse?: string;
}

export function chooseSandbox(i: {
  cli: HeadlessCli;
  confine: boolean;
  execPolicy: ExecPolicy;
  avail: SandboxAvailability;
}): SandboxDecision {
  if (!i.confine) return { kind: "none", effectiveExecPolicy: i.execPolicy };
  const outer: SandboxKind | undefined =
    i.avail.platform === "darwin" && i.avail.seatbelt
      ? "seatbelt"
      : i.avail.platform === "linux" && i.avail.bwrap
        ? "bwrap"
        : undefined;
  if (i.cli === "claude") {
    const builtin =
      (i.avail.platform === "darwin" && i.avail.seatbelt) ||
      (i.avail.platform === "linux" && i.avail.bwrap);
    if (builtin) return { kind: "claude-builtin", effectiveExecPolicy: i.execPolicy };
    if (i.execPolicy === "readonly")
      return {
        kind: "none",
        effectiveExecPolicy: "readonly",
        refuse:
          "readonly_unavailable: you asked for a read-only run, and this computer has no way to keep the AI from changing files, so it is not started",
      };
    return {
      kind: "none",
      effectiveExecPolicy: "confirm",
      degraded:
        "no sandbox is available on this computer, so this run fell back to confirm mode: some steps need approval first, and a step without approval is not done",
    };
  }
  if (outer) return { kind: outer, effectiveExecPolicy: i.execPolicy };
  return {
    kind: "none",
    effectiveExecPolicy: "confirm",
    degraded:
      "no sandbox is available on this computer, so this run fell back to confirm mode: some steps need approval first, and a step without approval is not done",
    refuse:
      "sandbox_unavailable: this CLI cannot ask the owner for permission, so it is not started",
  };
}
