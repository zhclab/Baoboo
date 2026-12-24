// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { appEntryProblem } from "./app-entry.js";
import { supportLabel } from "../adapters/support.js";
import fs from "node:fs";
import { formatBaobooId } from "@baoboo/protocol";
import { APPS, getApp, type AppPreset } from "../adapters/apps/index.js";
import {
  baobooCommand,
  locate,
  plan,
  entryPresent,
  removeEntry,
  writeEntry,
  SERVER_NAME,
} from "../adapters/connect.js";
import { ConfigError, ConfigStore, selectAgent } from "../core/config.js";
import { onPath as binOnPath } from "../core/host-paths.js";
import { CLAUDE_INSTALL_FOLDERS, resolveClaudeProgram } from "./claude-bin.js";
import { relocationVariable, sameLocation } from "../core/host-config.js";
import {
  knownLocations,
  leftBehind,
  recordRemoved,
  recordWritten,
} from "../adapters/host-locations.js";
import { appConnected } from "../core/removal-owed.js";
import { homeOfEnv, hostContext } from "../core/host-paths.js";

function shortTitle(t: string): string {
  return t.replace(/\s+(\(|\/| and ).*$/, "");
}

export function undoText(w: { file: string; replaced: boolean; backup?: string }): string {
  if (!w.replaced)
    return `This run added a Baoboo entry to ${w.file}. To undo it, remove only that entry.`;
  return w.backup
    ? `This run replaced the Baoboo entry in ${w.file}. To undo it, restore that entry from ${w.backup}.`
    : `This run replaced the Baoboo entry in ${w.file}, and Baoboo couldn't verify the backup for ${w.file}. Contact info@heybaoboo.com before editing the entry.`;
}

export function installed(
  app: AppPreset,
  env: NodeJS.ProcessEnv,
  claudeFolders: string[] = CLAUDE_INSTALL_FOLDERS,
): boolean {
  const onPath = (b: string): boolean => binOnPath(b, env);
  return (
    (app.detect.apps ?? []).some((a) => fs.existsSync(a)) ||
    (app.detect.bins ?? []).some(onPath) ||
    (app.id === "claude-code" && resolveClaudeProgram("claude", env, claudeFolders) !== undefined)
  );
}

export function connectCommand(o: {
  execPath?: string;
  home: string;
  app?: string;
  list?: boolean;
  agent?: string;
  remote?: boolean;
  url?: string;
  token?: string;
  command?: string;
  print?: boolean;
  bind?: boolean;
  scheduled?: number;
  userHome?: string;
  env?: NodeJS.ProcessEnv;
  configDir?: string;
  cwd?: string;
  out?: (l: string) => void;
}): void {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  if (o.list || !o.app) {
    out(
      `${"APP".padEnd(18)}${"INSTALLED".padEnd(11)}${"TIER".padEnd(22)}${"CONFIG".padEnd(9)}LEVEL`,
    );
    for (const a of APPS)
      out(
        `${a.id.padEnd(18)}${(a.webOnly ? "web" : installed(a, env) ? "yes" : "no").padEnd(11)}${a.tier.padEnd(22)}${(a.config ? "file" : "UI").padEnd(9)}${supportLabel(a.id)}`,
      );
    out("\nbaoboo connect <app> [--agent <Baoboo ID>] [--config-dir <folder>] [--print]");
    return;
  }
  const app = getApp(o.app);
  if (!app)
    throw new Error(
      `Baoboo does not know an app called "${o.app}". To see the apps it knows, run:\n  baoboo connect --list`,
    );
  if (app.webOnly) {
    for (const s of app.steps) out(s);
    return;
  }
  if (app.unavailable) {
    for (const s of app.steps) out(s);
    return;
  }
  if (o.remote)
    throw new Error(
      "Remote app connections are unavailable in this release. For local options, run:\n  baoboo connect --list",
    );
  const cs = new ConfigStore(o.home);
  const cfg = cs.load();
  const agent = selectAgent(cfg, o.agent);
  const mode = o.remote ? "remote" : "stdio";
  const cmd = baobooCommand({ agent: agent.handle, env, command: o.command });
  const refused =
    mode === "stdio" ? appEntryProblem(cmd, o.execPath, { command: o.command, env }) : undefined;
  if (refused) throw new Error(refused);
  const at = app.config
    ? locate(app.config, { env, home: o.userHome, cwd: o.cwd, configDir: o.configDir })
    : undefined;
  const p = plan(app, {
    mode,
    cmd,
    url: o.url,
    token: o.token ?? env.BAOBOO_REMOTE_TOKEN,
    hostFile: at?.file,
  });
  let wrote: { file: string; replaced: boolean; backup?: string } | undefined;
  out(`${app.title} <- ${formatBaobooId(agent.handle)} (${mode})`);
  if (app.config && at && !o.print) {
    const others = knownLocations(app.config.host, {
      baobooHome: o.home,
      env,
      home: o.userHome,
      cwd: o.cwd,
    }).filter((l) => !sameLocation(l, at));
    if (others.length > 0) {
      out(`${shortTitle(app.title)} settings Baoboo can see on this computer:`);
      for (const l of [at, ...others]) out(`  ${l.file}${l === at ? "  <- this one" : ""}`);
    }
    const r = writeEntry(app.config, p.entry!, { at, name: SERVER_NAME });
    if (!r.verified)
      throw new Error(
        `${app.title} is not connected: Baoboo's change to its settings file did not stick. To try again, run:\n  baoboo connect ${app.id}\nIf it fails again, run:\n  baoboo doctor`,
      );
    recordWritten(o.home, at);
    appConnected(o.userHome ?? homeOfEnv(env) ?? hostContext().home, env, o.home, app.id, at);
    if (r.changed)
      wrote = {
        file: r.path,
        replaced: r.replaced === true,
        ...(r.backup && fs.existsSync(r.backup) ? { backup: r.backup } : {}),
      };
    out(
      r.changed
        ? `Baoboo is now in ${shortTitle(app.title)}'s settings (${r.path}).${wrote?.backup ? `\nA copy of the old file was kept: ${wrote.backup}` : ""}`
        : `Baoboo is already in ${shortTitle(app.title)}'s settings (${r.path}).`,
    );
    out(
      `Baoboo used ${r.path}. ${at.measured ? `${shortTitle(app.title)} reads this file ${whyThisFile(at)}.` : ""}`.trim(),
    );
    const v = relocationVariable(app.config.host);
    if (others.length > 0 && v)
      out(
        `To connect another one, run this with the folder ${v} names for it:\n  baoboo connect ${app.id} --config-dir <folder>`,
      );
    if (!at.measured)
      out(
        `Baoboo has not checked where this version of ${shortTitle(app.title)} reads its settings. If Baoboo doesn't show up in ${shortTitle(app.title)}, run:\n  baoboo connect ${app.id} --print\nand add the entry in the app.`,
      );
    if (app.config.restart) out("Restart the app to load it.");
    else if (at.measured)
      out(
        `New ${shortTitle(app.title)} conversations load it; a conversation that is already open does not.`,
      );
  } else {
    out(
      `${app.config ? "Entry to add" : "This app is set up only in its own settings screen. Paste this where the steps below say"}:`,
    );
    out(p.printable);
    if (at) out(`(file: ${at.file})`);
  }
  for (const s of (app.config && at && !o.print ? app.afterWrite : undefined) ?? app.steps)
    out(`- ${s}`);
  if (app.nudge.scheduler && app.nudge.scheduler.level !== "unknown")
    out(
      "If your app supports scheduled tasks that can use Baoboo's tools, set one up there first.",
    );
  if (o.bind) {
    cs.update((c) => {
      const a = c.agents.find((x) => x.device_id === agent.device_id);
      if (!a)
        throw new ConfigError(
          `That AI was removed from this computer while Baoboo was connecting. To pick an AI, run:\n  baoboo ai list\n${
            wrote ? undoText(wrote) : "Baoboo didn't change the app's settings in this run."
          }`,
        );
      a.app = app.id;
      a.nudge = {
        ...(a.nudge ?? {}),
        ...(o.scheduled ? { scheduled_every_minutes: o.scheduled } : {}),
      };
      return c;
    });
    out(
      `Linked ${formatBaobooId(agent.handle)} to ${app.title}. Saved this app for ${formatBaobooId(agent.handle)} on this computer.`,
    );
  } else if (o.scheduled)
    out("Set up the scheduled task in the app first, then add --bind if you use --scheduled.");
}

function whyThisFile(at: ReturnType<typeof locate>): string {
  if (at.via === "flag") return `when ${at.variable} is set to ${at.dir}`;
  if (at.via === "env") return `because ${at.variable} is set to ${at.dir} here`;
  return at.variable ? `when ${at.variable} is not set` : "by default";
}

export function responds(app: AppPreset, scheduled?: number): string {
  const ext = app.nudge.external.find((e) => e.level === "verified-local");
  if (ext)
    return "yes, right away once a conversation is shared; until then it shows a notification";
  if (scheduled) return `yes, within about ${scheduled} minutes (your scheduled task)`;
  if (app.nudge.scheduler)
    return "yes, at the interval of a scheduled task you set up in the app; otherwise it shows a notification";
  return "no, it shows a notification and answers when you ask";
}

export function disconnectCommand(o: {
  home: string;
  app?: string;
  userHome?: string;
  env?: NodeJS.ProcessEnv;
  configDir?: string;
  cwd?: string;
  out?: (l: string) => void;
}): void {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  if (!o.app) throw new Error("usage: baoboo disconnect <app>");
  const app = getApp(o.app);
  if (!app)
    throw new Error(
      `Baoboo does not know an app called "${o.app}". To see the apps it knows, run:\n  baoboo connect --list`,
    );
  if (!app.config) {
    out(
      `Baoboo never changed ${shortTitle(app.title)}'s settings. If you added Baoboo there, remove "${SERVER_NAME}" in ${shortTitle(app.title)}'s settings to disconnect it.`,
    );
    return;
  }
  const cfgT = app.config;
  const where =
    o.configDir !== undefined
      ? [locate(cfgT, { env: o.env, home: o.userHome, cwd: o.cwd, configDir: o.configDir })]
      : knownLocations(cfgT.host, { baobooHome: o.home, env: o.env, home: o.userHome, cwd: o.cwd });
  const failed: string[] = [];
  let unread = false;
  for (const at of where) {
    const spots = [...leftBehind(o.home, at).map((file) => ({ ...at, file })), at];
    let clean = true;
    let removed = false;
    for (const spot of spots)
      try {
        const r = removeEntry(cfgT, { at: spot });
        if (r.changed)
          out(
            `removed from ${r.path}${r.backup ? `\nA copy of the old file was kept: ${r.backup}` : ""}`,
          );
        removed ||= r.changed;
        if (!r.verified || entryPresent(cfgT, r.path) === true) {
          clean = false;
          failed.push(r.path);
          out(`A "${SERVER_NAME}" entry is still in ${r.path}. Baoboo left it as it is.`);
        } else if (!removed && spot === at && (where.length === 1 || at.via !== "default"))
          out(`nothing to remove in ${r.path}`);
      } catch (e) {
        clean = false;
        failed.push(spot.file);
        unread = true;
        const code = (e as NodeJS.ErrnoException).code;
        const why =
          e instanceof SyntaxError ? "it is not valid JSON" : (code ?? (e as Error).message);
        out(`Baoboo left ${spot.file} as it is, because it could not work with it: ${why}`);
      }
    if (clean) recordRemoved(o.home, at);
  }
  if (failed.length)
    throw new Error(
      `Baoboo ${unread ? "may still be" : "is still"} set up in the ${failed.length === 1 ? "file" : "files"} named above. Remove "${SERVER_NAME}" there by hand, or to try again, run:\n  baoboo disconnect ${app.id}`,
    );
  const cs = new ConfigStore(o.home);
  if (cs.load().agents.some((a) => a.app === app.id))
    cs.update((c) => {
      for (const a of c.agents)
        if (a.app === app.id) {
          delete a.app;
          delete a.nudge;
        }
      return c;
    });
}
