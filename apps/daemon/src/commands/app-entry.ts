// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

const APP_NODE = /^(.+\.app)\/Contents\/MacOS\/baoboo-node$/;

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

export function appBundleOf(execPath: string = process.execPath): string | undefined {
  return APP_NODE.exec(execPath)?.[1];
}

export function appEntryProblem(
  cmd: { command: string; args: string[] },
  execPath: string = process.execPath,
  chosen: { command?: string; env?: NodeJS.ProcessEnv } = {},
): string | undefined {
  const app = appBundleOf(execPath);
  if (!app) return undefined;
  const main = path.join(app, "Contents/Resources/sidecar/main.mjs");
  if (real(cmd.command) === real(execPath) && real(cmd.args[0] ?? "") === real(main))
    return undefined;
  if (chosen.command)
    return "Baoboo couldn't use that program for its tools. Remove --command, then try again.";
  if (chosen.env?.BAOBOO_BIN)
    return "Baoboo couldn't use that program for its tools. Unset BAOBOO_BIN, then try again.";
  return "Baoboo couldn't use the selected program and script for its tools. Open Baoboo's Mac setup page at heybaoboo.com and follow the install steps it shows.";
}

export function shellQuoted(p: string): string {
  return /^[A-Za-z0-9_./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

export const WORK_FOLDERS_STAY =
  "Your work folders (usually ~/Baoboo/Workspaces) stay until you delete them.";

export function deleteDataCommand(execPath: string = process.execPath): string {
  const app = appBundleOf(execPath);
  if (!app) return "baoboo uninstall --delete-keys";
  const main = path.join(app, "Contents/Resources/sidecar/main.mjs");
  return `${shellQuoted(execPath)} ${shellQuoted(main)} uninstall --delete-keys`;
}

function firstOnPath(env: NodeJS.ProcessEnv): string | undefined {
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const f = path.join(dir, "baoboo");
    try {
      fs.accessSync(f, fs.constants.X_OK);
      if (fs.statSync(f).isFile()) return f;
    } catch {
    }
  }
  return undefined;
}

const COMMAND =
  /(^|[\s`!(])baoboo (?=(?:setup|allow|share|stop-sharing|sharing|run|service|doctor|status|migrate|restore-data|update|ai|logout|uninstall)\b)/g;

export function shownCommands(
  env: NodeJS.ProcessEnv,
  line: string,
  execPath = process.execPath,
): string {
  const launcher = env.BAOBOO_LAUNCHER;
  const runnable = (f: string): boolean => {
    try {
      fs.accessSync(f, fs.constants.X_OK);
      return fs.statSync(f).isFile();
    } catch {
      return false;
    }
  };
  if (!launcher || !path.isAbsolute(launcher) || !runnable(launcher)) {
    const entry = env.BAOBOO_ENTRY;
    if (!entry || !path.isAbsolute(entry)) return line;
    const commands = appBundleOf(execPath) ? COMMAND : /(:\n {2})baoboo (?=(?:setup|doctor)\b)/g;
    return line.replace(
      commands,
      (_m, pre: string) => `${pre}${shellQuoted(execPath)} ${shellQuoted(entry)} `,
    );
  }
  const first = firstOnPath(env);
  if (first && real(first) === real(launcher)) return line;
  return line.replace(COMMAND, (_m, pre: string) => `${pre}${shellQuoted(launcher)} `);
}
