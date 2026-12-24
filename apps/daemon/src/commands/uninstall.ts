// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { owedFiles, remembered } from "../session-bind/owed-restore.js";
import {
  homeStateFiles,
  removeAskForksFolder,
  finishDelete,
  removeFolders,
  removeHomeStateFiles,
} from "../core/local-leftovers.js";
import { eraseAllOutside, tidyOwed } from "../core/interrupted.js";
import type { OwedRestore } from "../session-bind/owed-restore.js";
import { claudeConfigDir } from "../core/host-config.js";
import { dlBaseFile } from "./update.js";
import { preAllowRecordFile, removePreAllowedTools } from "./preallow.js";
import {
  holds,
  merged,
  nothingOwed,
  owes,
  owingFile,
  owingLines,
  readOwing,
  retryOwing,
  rulesOwed,
  saveOwing,
  toolsAway,
  toolsMoved,
  toolsOwed,
  type Owing,
} from "../core/removal-owed.js";
import { driveAway, movedNote } from "../core/drive.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatBaobooId } from "@baoboo/protocol";
import { askYesNo } from "../core/ask.js";
import { buildAgentContext } from "../core/agent-context.js";
import { ConfigStore } from "../core/config.js";
import { holderLabel, holdersIn, readLock } from "../core/lock.js";
import { isOldBaobooHolder, processFacts, type ProcessFacts } from "../core/holder-identity.js";
import { BindStore } from "../session-bind/bind-store.js";
import { restoreEffectsReport } from "../session-bind/effects.js";
import { baobooHomeIn, userHome as hostUserHome } from "../core/host-paths.js";
import { stateFolder } from "../session-bind/roster-anchor.js";
import { HomeChangedError, logoutCommand } from "./logout.js";
import { readPendingRevokes } from "../core/pending-revokes.js";
import { stopBackground, type StopResult } from "./background-control.js";
import { serviceCommand, type LoginServiceRemoval } from "./service.js";
import {
  realAppLoginDeps,
  removeStaleAppLoginItem,
  type AppLoginRemoval,
} from "./app-login-item.js";
import { SHARE_HOSTS, unregisterTools } from "./tools.js";
import { APPS } from "../adapters/apps/index.js";
import { entryPresent, listBackups } from "../adapters/connect.js";
import { hostLocationsFile, knownLocations } from "../adapters/host-locations.js";
import { liveCopyDir, prevCopyDir } from "../core/update-guard.js";
import { ownNpmFolder } from "../core/install-recovery.js";
import { appBundleOf, shellQuoted } from "./app-entry.js";
import { escapesUp } from "../core/paths.js";

export interface UninstallDeps {
  service: (sub: "uninstall") => Promise<LoginServiceRemoval | "failed">;
  stopBackground?: (home: string, out: (l: string) => void) => Promise<StopResult>;
  stopPid: (pid: number) => boolean;
  identify?: (pid: number) => Promise<ProcessFacts>;
  userHome: string;
  isTty: boolean;
  appLoginItem?: () => Promise<AppLoginRemoval>;
  programDir?: string;
}

export const realUninstallDeps = (home: string): UninstallDeps => ({
  service: async (sub) => {
    let found: LoginServiceRemoval | undefined;
    const code = await serviceCommand({ sub, home, removing: (r) => (found = r) });
    return found ?? (code === 0 ? "none" : "failed");
  },
  stopPid: (pid) => {
    if (!Number.isSafeInteger(pid) || pid <= 1) return false;
    try {
      process.kill(pid, "SIGTERM");
      return true;
    } catch {
      return false;
    }
  },
  userHome: hostUserHome(),
  isTty: !!process.stdin.isTTY && !!process.stdout.isTTY,
});

export type HomeVerdict = "ok" | "link" | "unverified";
export function homeVerdict(dir: string, userHome: string = hostUserHome()): HomeVerdict {
  const d = path.resolve(dir);
  if (d === path.parse(d).root || d === path.resolve(userHome)) return "unverified";
  if (isHomeOrAncestor(d, userHome)) return "unverified";
  const own = (p: string): fs.Stats | undefined => {
    try {
      return fs.lstatSync(p);
    } catch {
      return undefined;
    }
  };
  const self = own(d);
  if (self?.isSymbolicLink()) return "link";
  if (!self?.isDirectory()) return "unverified";
  return own(path.join(d, "config.yaml"))?.isFile() || own(path.join(d, "agents"))?.isDirectory()
    ? "ok"
    : "unverified";
}

function isHomeOrAncestor(dir: string, userHome: string): boolean {
  let target: fs.Stats;
  try {
    target = fs.statSync(dir);
  } catch {
    return false;
  }
  let cur: string;
  try {
    cur = fs.realpathSync(userHome);
  } catch {
    cur = path.resolve(userHome);
  }
  for (;;) {
    try {
      const st = fs.statSync(cur);
      if (st.dev === target.dev && st.ino === target.ino) return true;
    } catch {
    }
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

export function dirIdentity(dir: string): string | undefined {
  try {
    const st = fs.lstatSync(dir);
    return st.isDirectory() ? `${st.dev}:${st.ino}` : undefined;
  } catch {
    return undefined;
  }
}

const isLink = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

export function looksLikeBaobooHome(dir: string, userHome: string = hostUserHome()): boolean {
  return homeVerdict(dir, userHome) === "ok";
}

export function homeRefusal(dir: string, verdict: "link" | "unverified", again = true): string {
  const tail = again ? " Check which folder Baoboo uses." : "";
  return verdict === "link"
    ? `${dir} points to another folder, so Baoboo left it in place.${tail}`
    : `Baoboo left ${dir} in place because it couldn't verify the folder.${tail}`;
}

export type UninstallVerdict = "deleted" | "kept" | "declined" | "refused" | "incomplete";

function writeResult(
  file: string | undefined,
  home: string,
  verdict: UninstallVerdict,
  left: string[],
): void {
  if (!file) return;
  const clean = (v: string): string => v.replace(/[\r\n]+/g, " ");
  try {
    fs.writeFileSync(
      file,
      [
        `home=${clean(path.resolve(home))}`,
        `verdict=${verdict}`,
        ...left.map((l) => `left=${clean(l)}`),
      ].join("\n") + "\n",
    );
  } catch {
  }
}

function unreadRecord(file: string): boolean {
  try {
    JSON.parse(fs.readFileSync(file, "utf8"));
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export async function uninstallCommand(opts: {
  home: string;
  deleteKeys?: boolean;
  yes?: boolean;
  env?: NodeJS.ProcessEnv;
  ask?: (q: string) => Promise<string>;
  out?: (l: string) => void;
  deps?: UninstallDeps;
  execPath?: string;
  rawHome?: string;
}): Promise<number> {
  const o = opts;
  const say = o.out ?? ((l) => process.stdout.write(l + "\n"));
  let said = 0;
  const out = (l: string): void => {
    said++;
    say(l);
  };
  const d = o.deps ?? realUninstallDeps(o.home);
  const env = o.env ?? process.env;
  const resultFile = env.BAOBOO_UNINSTALL_RESULT || undefined;
  if (o.deleteKeys && (o.rawHome ?? "").split(/[\\/]/).includes("..")) {
    out(
      `BAOBOO_HOME (${o.rawHome}) has a ".." part, so Baoboo deletes nothing. Set it to the full path of the folder, then run the removal command again.`,
    );
    writeResult(resultFile, o.home, "refused", []);
    return 1;
  }
  const store = new ConfigStore(o.home);
  const cfg = store.load();
  const existedAtStart = present(o.home);

  const svc = await d.service("uninstall").catch(() => "failed" as const);
  if (svc === "removed") out("Start at login: removed.");
  else if (svc === "foreign")
    out(
      "Start at login: a login item with Baoboo's name was not made by Baoboo, so it was left as it is.",
    );
  else if (svc === "failed")
    out(
      "Start at login: could not be checked. To remove it, run this in Terminal:\n  baoboo service uninstall",
    );
  const appItem = await (
    d.appLoginItem ?? (() => removeStaleAppLoginItem(realAppLoginDeps(d.userHome)))
  )().catch(() => "failed" as const);
  if (appItem === "removed") out("Launch at login for the removed Baoboo app: removed.");
  else if (appItem === "failed")
    out(
      "Baoboo couldn't check its Launch at login setting. If the app still opens at login, turn off Launch at login in its menu, then try uninstalling again.",
    );

  const bg = await (d.stopBackground ?? ((h, w) => stopBackground(h, { out: w })))(o.home, out);
  if (bg === "stopped") out("Baoboo in the background: stopped.");
  const programRuns = readLock(path.join(o.home, "runner.lock")) !== undefined;
  for (const a of cfg.agents) {
    const lock = readLock(path.join(store.paths.agentDir(a.device_id), "engine.lock"));
    if (!lock) continue;
    const name = formatBaobooId(a.handle);
    if (lock.role === "engine" && programRuns) {
      out(
        `${name}: still kept online by the Baoboo background program. Stop it, then run uninstall again:\n  baoboo run --stop\n  baoboo uninstall`,
      );
      continue;
    }
    if (lock.role === "desktop") {
      out(
        `${name}: kept online by an older Baoboo desktop app. Quit that app to stop it, then run uninstall again.`,
      );
      continue;
    }
    if (!lock.pid) {
      out(
        `${name}: kept online by ${holderLabel(lock.role, lock.pid)}. Quit every Baoboo window and press Ctrl-C in any terminal where Baoboo is running, then run:\n  baoboo run --stop\n  baoboo uninstall`,
      );
      continue;
    }
    const facts = await (d.identify ?? processFacts)(lock.pid).catch((): ProcessFacts => ({}));
    if (!isOldBaobooHolder(lock, facts)) {
      out(
        `${name}: the process ${lock.pid} can't be confirmed as Baoboo, so it was left alone. To see what it is, run:\n  ps -p ${lock.pid} -o command=\nIf that shows baoboo, stop it and run this again:\n  kill ${lock.pid}\n  baoboo uninstall`,
      );
      continue;
    }
    out(
      `${name}: ${d.stopPid(lock.pid) ? `stopped ${holderLabel(lock.role, lock.pid)}.` : `could not stop ${holderLabel(lock.role, lock.pid)}. Quit it yourself (Ctrl-C in its terminal, or quit the app), then run:\n  baoboo uninstall`}`,
    );
  }

  const shareLeft: Array<{ line: string; file?: string }> = [];
  for (const a of cfg.agents) {
    try {
      const ctx = buildAgentContext(o.home, a, { logName: "uninstall", stderr: false, env });
      try {
        const bs = new BindStore(ctx.store);
        const b = bs.getBinding();
        if (b) {
          const rctx = { home: o.home, ai: a.actor_id.toLowerCase() };
          const [mine] = remembered([{ workdir: b.workdir, ...b.restore }], rctx);
          const restore = { permissions: mine!.permissions, instructions: mine!.instructions };
          bs.setBinding({ ...b, restore: { ...b.restore, ...restore } });
          const rep = restoreEffectsReport({ restore }, rctx);
          const who = formatBaobooId(a.handle);
          if (rep.left.length === 0) {
            if (rep.missing.some(driveAway)) bs.setOwed([...bs.getOwed(), mine!]);
            bs.clearBinding();
            out(
              rep.total > 0 && rep.missing.length === rep.total
                ? `${who}: stopped sharing on this computer. Nothing was removed: Baoboo did not find ${rep.missing.join(" or ")}. If you moved ${rep.missing.length > 1 ? "them" : "it"}, delete Baoboo's lines there.`
                : rep.missing.length > 0
                  ? `${who}: stopped sharing on this computer and removed Baoboo's changes in ${b.workdir}. Not found, so not changed: ${rep.missing.join(", ")}.`
                  : `${who}: stopped sharing on this computer and removed Baoboo's changes in ${b.workdir}.`,
            );
          } else {
            out(
              `${who}: could not remove all of Baoboo's changes in ${b.workdir}. Baoboo kept its note of them. Fix each file by hand:`,
            );
            for (const l of rep.left) {
              out(`  ${l.file}: ${l.why}\n    To fix: ${l.edit}`);
              shareLeft.push({
                line: `${l.file} still holds Baoboo's sharing change (${l.edit})`,
                file: l.file,
              });
            }
          }
        }
        if (!b && bs.damaged())
          out(
            `${formatBaobooId(a.handle)}: Baoboo could not read what it added to your project. If you shared this AI, delete Baoboo's lines there.`,
          );
        bs.clearPending();
      } finally {
        ctx.close();
      }
    } catch {
    }
  }

  const owedNamed = new Set<string>();
  const owedProjects: OwedRestore[] = [];
  for (const x of tidyOwed(o.home, cfg.agents)) {
    for (const l of x.left) owedNamed.add(l.file);
    owedProjects.push(...x.owed);
    if (x.moved.length > 0) out(movedNote(x.moved));
    if (x.left.length === 0) continue;
    out(
      `${formatBaobooId(x.handle)}: Baoboo's lines from an earlier stop may still be in these files. Delete them yourself, or let Baoboo try again later:\n  ${x.left.map((l) => `${l.file}: ${l.edit}`).join("\n  ")}`,
    );
  }

  let toolsTouched = false;
  const tools = toolsAway(SHARE_HOSTS, o.home);
  const lostTools = toolsMoved(SHARE_HOSTS, o.home);
  if (lostTools.length > 0) out(movedNote(lostTools));
  for (const r of unregisterTools({ home: o.home, userHome: d.userHome, env })) {
    if (!r.ok) tools.push(...toolsOwed(r.app, o.home, d.userHome, env));
    if (r.changed || !r.ok) {
      out(r.message);
      toolsTouched = true;
    }
  }
  if (toolsTouched)
    out(
      'Tool entries you added by hand (in a project\'s .mcp.json or another Claude folder) are left in place. Delete the "baoboo" entry there.',
    );
  const pre = removePreAllowedTools(o.home);
  if (pre) out(pre);
  const owingAt = owingFile(d.userHome, env, o.home);
  let found = merged(nothingOwed(), { projects: owedProjects, tools, rules: rulesOwed(o.home) });
  const record = (more: Partial<Owing> = {}): void => {
    found = merged(found, more);
    saveOwing(owingAt, found);
  };
  const projectFiles = new Set([
    ...owedNamed,
    ...shareLeft.flatMap((e) => (e.file ? [e.file] : [])),
  ]);

  const keyCopies = ((): number => {
    try {
      return readPendingRevokes(o.home).filter((e) => !e.final).length;
    } catch {
      return 1;
    }
  })();
  const keysExist = cfg.agents.length > 0 || keyCopies > 0;
  const stillActs = keysExist
    ? "Whoever keeps this folder can still act as your AI until you remove this computer: open that AI in the Baoboo app and choose Remove this computer."
    : "If this computer still appears under an AI, open that AI in the Baoboo app and choose Remove this computer.";
  let deleted = false;
  const leftEntries: Array<{ line: string; file?: string }> = [...shareLeft];
  let stopped = false;
  let declined = false;
  let holdersStop = false;
  let incomplete = false;
  const holders = o.deleteKeys && present(o.home) ? holdersIn(o.home) : [];
  if (holders.length > 0) holdersStop = true;
  if (holders.length > 0)
    out(
      `Baoboo is still running, so its local data folder was kept. Quit every Baoboo window and press Ctrl-C in any terminal where Baoboo is running, then run:\n  baoboo run --stop\n  baoboo uninstall --delete-keys\nStill running: ${holders.join(", ")}`,
    );
  const verdict = homeVerdict(o.home, d.userHome);
  const isBaobooHome = verdict === "ok";
  const checkedAs = dirIdentity(o.home);
  let refused = false;
  if (o.deleteKeys && holders.length === 0 && present(o.home) && verdict !== "ok") {
    refused = true;
    out(homeRefusal(o.home, verdict, !resultFile));
  }
  if (o.deleteKeys && holders.length === 0 && present(o.home) && isBaobooHome) {
    let go = !!o.yes;
    if (!go) {
      if (!d.isTty && !o.ask) out("Deleting keys needs an answer in a terminal (or --yes).");
      else {
        out(
          `Delete Baoboo's local folder at ${o.home}, including any keys, settings, message copies and logs inside it? This can't be undone.`,
        );
        const q = "Delete it? [y/N] ";
        if (o.ask) {
          const a = (await o.ask(q)).trim().toLowerCase();
          go = a === "y" || a === "yes";
        } else go = await askYesNo(q);
      }
    }
    const late = go ? holdersIn(o.home) : [];
    if (late.length > 0) {
      go = false;
      holdersStop = true;
      out(
        `Baoboo started while you were answering (${late.join(", ")}), so its local data folder was kept. Quit every Baoboo window and press Ctrl-C in any terminal where Baoboo is running, then run:\n  baoboo run --stop\n  baoboo uninstall --delete-keys`,
      );
    }
    const swapped = (): boolean => {
      const nowAs = dirIdentity(o.home);
      if (isLink(o.home)) {
        out(homeRefusal(o.home, "link", !resultFile));
        return true;
      }
      if (nowAs !== checkedAs) {
        out(
          `The folder at ${o.home} changed while Baoboo was waiting. Check the folder, then run the removal command again.`,
        );
        return true;
      }
      return false;
    };
    if (go && swapped()) {
      go = false;
      refused = true;
    }
    if (go) {
      if (keysExist)
        try {
          await logoutCommand({
            home: o.home,
            all: true,
            out: () => undefined,
            problems: (l, file) => {
              if (!(file && owedNamed.has(file))) leftEntries.push({ line: l, file });
            },
            env,
            guard: () => {
              if (isLink(o.home) || dirIdentity(o.home) !== checkedAs) throw new HomeChangedError();
            },
          });
        } catch (e) {
          if (e instanceof HomeChangedError) {
            stopped = true;
            refused = true;
            swapped();
          } else
            out(
              `Not every AI could be taken off this computer cleanly. In the Baoboo app, open each of your AIs and remove this computer there if it is still listed.\nDetails: ${(e as Error).message}`,
            );
        }
      if (!stopped)
        for (const name of unconfirmedRemovals(o.home))
          out(
            `Baoboo couldn't let the app know that ${name} was removed from this computer, and nothing here will try again after this. In the Baoboo app, open ${name} and remove this computer there.`,
          );
      let homeGone = false;
      let kept = false;
      if (stopped || swapped()) {
        refused = true;
      } else {
        const claudeDir = claudeConfigDir(env, d.userHome);
        const isDefault = path.resolve(o.home) === baobooHomeIn(path.resolve(d.userHome));
        let unsaved = false;
        try {
          if (owes(found) || readOwing(owingAt) === "unread") record();
        } catch {
          unsaved = true;
        }
        const erased = eraseAllOutside(o.home, cfg.agents, claudeDir, (all) => {
          for (const f of owedFiles(all)) projectFiles.add(f);
          record({ projects: all });
        });
        const stuck = [
          ...(unsaved ? [owingAt] : []),
          ...[hostLocationsFile(o.home), preAllowRecordFile(o.home)].filter(unreadRecord),
          ...erased,
          ...(isDefault ? removeAskForksFolder(claudeDir) : []),
        ];
        if (stuck.length > 0) {
          kept = true;
          incomplete = true;
          leftEntries.push(...stuck.map((f) => ({ line: f, file: f })));
          out(
            `Baoboo kept its data folder at ${o.home}, because these could not be read or cleared and it needs the folder to find them:\n  ${stuck.join("\n  ")}\nCheck that you can open and change them (a damaged file can be deleted), then run:\n  baoboo uninstall --delete-keys`,
          );
        }
      }
      let others: string[] = [];
      if (!refused && !kept) {
        others = otherAppsLeft(o.home, d.userHome, env);
        const outside = homeStateFiles(o.home, { env });
        const counters =
          path.resolve(o.home) === baobooHomeIn(path.resolve(d.userHome))
            ? ["roster-hwm", "policy-anchor", "team-anchor"].map((f) =>
                path.join(stateFolder(d.userHome, process.platform, env), f),
              )
            : [];
        const left = [...removeHomeStateFiles(outside), ...removeFolders(counters)];
        try {
          fs.rmSync(o.home, { recursive: true, force: true });
        } catch {
          const stuck = finishDelete(o.home);
          if (stuck) {
            out(`Baoboo could not delete ${stuck.path} (${stuck.code}).`);
            try {
              fs.mkdirSync(path.join(o.home, "agents"), { recursive: true });
            } catch {
            }
          }
        }
        homeGone = !present(o.home);
        if (left.length > 0) {
          incomplete = true;
          out(
            `Some of Baoboo's files outside ${o.home} could not be deleted. Delete them yourself before you install Baoboo again:\n  ${left.join("\n  ")}`,
          );
        }
        leftEntries.push(...left.map((f) => ({ line: f, file: f })));
        const inside = (f: string): boolean => {
          const rel = path.relative(path.resolve(o.home), path.resolve(f));
          return rel !== "" && !escapesUp(rel) && !path.isAbsolute(rel);
        };
        const still = leftEntries.filter(
          (e) =>
            !(e.file && inside(e.file) && !present(e.file)) &&
            !(e.file && projectFiles.has(e.file)),
        );
        leftEntries.splice(0, leftEntries.length, ...still);
        const lines = leftEntries.map((e) => e.line).filter((l) => !left.includes(l));
        if (lines.length > 0 && homeGone) {
          incomplete = true;
          out(
            `Baoboo could not remove everything outside ${o.home}:\n  ${lines.join("\n  ")}\nDelete those yourself before you install Baoboo again.`,
          );
        }
        if (homeGone)
          rememberLeft(
            d.userHome,
            env,
            o.home,
            leftEntries.flatMap((e) => (e.file ? [e.file] : [])),
          );
      }
      if (homeGone) {
        deleted = true;
        out(`Deleted ${o.home}.`);
        for (const l of others) out(l);
      } else if (!refused && !kept) {
        incomplete = true;
        out(
          `Baoboo couldn't delete all of ${o.home}. Check that you can delete the files there. Then run again:\n  baoboo uninstall --delete-keys`,
        );
      }
    } else if (late.length === 0) {
      if (!refused) declined = true;
      out(`Baoboo kept its local data folder at ${o.home}.`);
      if (!refused) out("If you change your mind, run the same removal command again.");
    }
  }
  const prev = prevCopyDir(d.programDir ?? liveCopyDir());
  try {
    fs.rmSync(prev, { recursive: true, force: true });
  } catch {
  }
  if (present(prev)) {
    incomplete = true;
    leftEntries.push({ line: prev });
    out(
      `Baoboo couldn't delete the copy an update kept at ${prev}. To delete it, run:\n  sudo rm -rf ${shellQuoted(prev)}`,
    );
  }
  let owing: Owing;
  let listFailed = false;
  try {
    record();
    owing = retryOwing(d.userHome, env, o.home, out);
  } catch {
    owing = found;
    listFailed = true;
  }
  if (listFailed && !owes(owing)) {
    incomplete = true;
    leftEntries.push({ line: owingAt });
    out(
      `Not finished yet. Baoboo couldn't read or save its list of changes still to undo, at ${owingAt}. Baoboo keeps that file. Make it readable and its folder writable, then run the removal command again.`,
    );
  }
  if (owes(owing)) {
    incomplete = true;
    const lines = owingLines(owing);
    const kept = readOwing(owingAt);
    const onRecord = kept !== "unread" && holds(kept, owing);
    out(
      `Not finished yet. Baoboo could not reach or change these:\n  ${lines.join("\n  ")}\n` +
        (onRecord
          ? "They are on record, and Baoboo tries again with your next baoboo command. Connect the drive or make the file readable, then run the removal command again."
          : `Baoboo couldn't save this list to ${owingAt}, so it won't try these again by itself. Make the changes above yourself, or make that file's folder writable and run the removal command again.`),
    );
    leftEntries.push(...lines.map((line) => ({ line })));
  }
  const stillThere = present(o.home);
  const earlier = o.deleteKeys && !existedAtStart ? recheckLeft(d.userHome, env, o.home) : [];
  if (earlier.length > 0) {
    incomplete = true;
    out(
      `Baoboo could not remove everything outside ${o.home}:\n  ${earlier.join("\n  ")}\nDelete those yourself before you install Baoboo again.`,
    );
    leftEntries.push(...earlier.map((f) => ({ line: f, file: f })));
  }
  const verdictOut: UninstallVerdict = ((): UninstallVerdict => {
    if (holdersStop || incomplete) return "incomplete";
    if (!o.deleteKeys) return !stillThere ? "deleted" : isBaobooHome ? "kept" : "refused";
    if (!existedAtStart) return "deleted";
    if (refused || !isBaobooHome) return "refused";
    if (deleted && !stillThere) return "deleted";
    return declined ? "declined" : "incomplete";
  })();
  writeResult(
    resultFile,
    o.home,
    verdictOut,
    verdictOut === "deleted"
      ? []
      : [...leftEntries.map((e) => e.line), ...(stillThere ? whatStays(o.home, keysExist) : [])],
  );
  const forInstaller = !!resultFile && !o.deleteKeys;
  if (said) out("");
  if (forInstaller) {
    if (stillThere && !isBaobooHome)
      out(homeRefusal(o.home, verdict === "link" ? "link" : "unverified", !resultFile));
  } else if (!deleted && present(o.home)) {
    const stays = whatStays(o.home, keysExist);
    out(`Still on this computer: ${o.home}${stays.length > 0 ? ` (${stays.join(", ")})` : ""}.`);
    out(
      (refused || declined || (o.deleteKeys && !isBaobooHome)
        ? ""
        : "To remove Baoboo's local data, run:\n  baoboo uninstall --delete-keys\n") + stillActs,
    );
  }
  if (forInstaller && stillThere) out(stillActs);
  if (!appBundleOf(o.execPath)) {
    const own = ownNpmFolder(d.userHome, d.programDir ?? liveCopyDir());
    out(
      `Last step, to remove the program itself, run:\n  npm uninstall -g ${own ? `--prefix ${shellQuoted(own)} ` : ""}baoboo-cli`,
    );
  }
  if (cfg.agents.length > 0)
    out(
      "This uninstall is for this computer. To remove an AI from your account, open it in the Baoboo app and choose Delete this AI.",
    );
  return incomplete ? 3 : 0;
}

function otherAppsLeft(home: string, userHome: string, env: NodeJS.ProcessEnv): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const copies = new Set<string>();
  for (const app of APPS) {
    if (!app.config) continue;
    for (const at of knownLocations(app.config.host, { baobooHome: home, env, home: userHome })) {
      for (const n of listBackups(at.file)) copies.add(path.join(path.dirname(at.file), n));
      if ((SHARE_HOSTS as readonly string[]).includes(app.id) || seen.has(at.file)) continue;
      seen.add(at.file);
      if (entryPresent(app.config, at.file) === true)
        lines.push(
          `${app.title} still lists Baoboo in ${at.file}. To take it out, run:\n  baoboo disconnect ${app.id}\nOr delete the "baoboo" entry there.`,
        );
    }
  }
  if (copies.size > 0)
    lines.push(
      `Old copies of app settings that Baoboo made are still here. Delete them if you don't need them:\n  ${[...copies].join("\n  ")}`,
    );
  return lines;
}

function leftNote(userHome: string, env: NodeJS.ProcessEnv, home: string): string {
  const key = createHash("sha256").update(path.resolve(home)).digest("hex").slice(0, 16);
  return path.join(stateFolder(userHome, process.platform, env), `uninstall-left-${key}.json`);
}

function rememberLeft(
  userHome: string,
  env: NodeJS.ProcessEnv,
  home: string,
  files: string[],
): void {
  const note = leftNote(userHome, env, home);
  try {
    if (files.length === 0) {
      fs.rmSync(note, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, JSON.stringify({ home: path.resolve(home), files }));
  } catch {
  }
}

function recheckLeft(userHome: string, env: NodeJS.ProcessEnv, home: string): string[] {
  const note = leftNote(userHome, env, home);
  let files: string[];
  try {
    const j = JSON.parse(fs.readFileSync(note, "utf8")) as { home?: unknown; files?: unknown };
    if (j.home !== path.resolve(home) || !Array.isArray(j.files)) return [];
    files = j.files.filter((f): f is string => typeof f === "string" && path.isAbsolute(f));
  } catch {
    return [];
  }
  const left = files.filter((f) => {
    try {
      fs.rmSync(f, { force: true });
    } catch {
    }
    return present(f);
  });
  rememberLeft(userHome, env, home, left);
  return left;
}

function unconfirmedRemovals(home: string): string[] {
  try {
    return readPendingRevokes(home)
      .filter((e) => !e.final)
      .map((e) => formatBaobooId(e.handle));
  } catch {
    return ["an AI you removed (the list could not be read)"];
  }
}

export function whatStays(home: string, keysExist: boolean): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(home);
  } catch {
    return keysExist ? ["the device key"] : [];
  }
  const has = (n: string): boolean => names.includes(n);
  const out: string[] = [];
  const named = new Set<string>();
  const take = (label: string, ...files: string[]): void => {
    const here = files.filter(has);
    for (const f of here) named.add(f);
    if (here.length > 0) out.push(label);
  };
  take("settings", "config.yaml");
  if (keysExist) out.push("the device key");
  take("message cache", "agents");
  take("logs", "logs");
  take("the private download address you installed from", path.basename(dlBaseFile(home)));
  if (names.some((n) => !named.has(n))) out.push("other Baoboo files");
  return out;
}
