// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import {
  checkMigration,
  MIGRATE_SENTENCES,
  runMigration,
  SHOW_AFTER_FAILURES,
  type MigrationStep,
} from "../core/migrate/runner.js";
import { checkStartGate, GATE_EXIT } from "../core/migrate/gate.js";
import { readDataVersion, releaseOfDataVersion } from "../core/migrate/data-version.js";
import { listSchemaBackups } from "../core/migrate/data-schema.js";
import {
  MIGRATION_DIR,
  readJournal,
  reviewReadSeq,
  unreadReview,
} from "../core/migrate/journal.js";
import { ackReview } from "../core/migrate/notice.js";
import { versionInfo } from "../version.js";
import { assignFolder } from "../core/migrate/steps/folders.js";
import { defaultStopOldDeps, stopOldCopies, type StopOldDeps } from "../core/stop-old-copy.js";

export const MIGRATE_STOP = {
  stopped: "Stopped the earlier version of Baoboo that was running.",
  notStopped:
    "An earlier copy of Baoboo may still be running. Quit it (press Ctrl-C in the Terminal window where it runs) or restart this computer. Then run:\n  baoboo migrate\nIf Terminal doesn't know the baoboo command yet, open heybaoboo.com and follow the install steps for your computer.",
} as const;

type Out = (l: string) => void;

export interface MigrateOptions {
  home: string;
  assign?: { folder: string; ai: string };
  check?: boolean;
  showBackup?: boolean;
  done?: boolean;
  stopEarlier?: boolean;
  stopDeps?: Partial<StopOldDeps>;
  out?: Out;
  env?: NodeJS.ProcessEnv;
  steps?: readonly MigrationStep[];
  retryDelaysMs?: readonly number[];
}

export async function migrateCommand(o: MigrateOptions): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  const modes = [o.check, o.showBackup, o.done, o.assign].filter(Boolean).length;
  if (modes > 1 || (o.stopEarlier && modes > 0)) {
    out(
      "Usage: baoboo migrate [--check | --show-backup | --done | --assign <folder> <Baoboo ID>] (one at a time)",
    );
    return 1;
  }
  const gate = checkStartGate({
    home: o.home,
    role: o.check || o.showBackup ? "migrate-check" : "migrate",
  });
  if (!gate.ok) {
    out(gate.refusal.message);
    return GATE_EXIT;
  }

  if (o.showBackup) return showBackup(o.home, out);

  if (o.assign) {
    const r = assignFolder({ home: o.home, folder: o.assign.folder, ai: o.assign.ai, env });
    out(r.ok ? `${r.ai} now has this folder: ${r.target}` : r.message);
    return r.ok ? 0 : 1;
  }

  if (o.done) {
    ackReview(o.home, undefined, env);
    out("Marked as read. Baoboo's status no longer lists what the update changed.");
    return 0;
  }

  if (o.check) {
    const r = await checkMigration({ home: o.home, steps: o.steps, env });
    if (r.kind === "busy") {
      out(MIGRATE_SENTENCES.busy(r.holder));
      return 1;
    }
    if (r.failed.length) {
      out("These parts of the update are not finished on this computer:");
      for (const f of r.failed) out(`  - ${f.thing}`);
      out(
        r.damaged
          ? "Baoboo couldn't rebuild the update record. To check this computer, run:\n  baoboo doctor\nIf you need help, send the details above to info@heybaoboo.com."
          : "To finish the update, run:\n  baoboo migrate",
      );
      return 1;
    }
    out(
      r.rebuilt
        ? "Every check passed. Baoboo's update record on this computer was written again."
        : "Every check passed. Nothing needed to change.",
    );
    return 0;
  }

  const installer = env.BAOBOO_INSTALLER_MIGRATION === "1";
  if (o.stopEarlier) {
    const st = await stopOldCopies(o.home, { ...defaultStopOldDeps(), ...o.stopDeps });
    if (st === "not_stopped") {
      out(
        installer
          ? "An earlier copy of Baoboo may still be running. Quit it from the Terminal where it runs or restart this computer before retrying."
          : MIGRATE_STOP.notStopped,
      );
      return 1;
    }
    if (st === "stopped") out(MIGRATE_STOP.stopped);
  }

  if (installer) out(MIGRATE_SENTENCES.updating);
  const r = await runMigration({
    home: o.home,
    steps: o.steps,
    env,
    out: installer ? undefined : out,
    retryDelaysMs: o.retryDelaysMs,
  });
  if (r.kind === "busy") {
    out(
      installer
        ? `Another Baoboo process is still using this data (${r.holder}). Let it finish or quit it before retrying.`
        : r.ai
          ? MIGRATE_SENTENCES.aiHeld(r.holder)
          : MIGRATE_SENTENCES.busy(r.holder),
    );
    return 1;
  }
  for (const s of r.steps) {
    if (installer) {
      if (s.outcome === "unavailable") out(MIGRATE_SENTENCES.waits(s.thing));
      if (s.error) out(`${s.thing}: ${s.error.split("\n")[0]}`);
      continue;
    }
    if (s.outcome === "failed")
      out(
        s.shown
          ? MIGRATE_SENTENCES.couldNotFinish(s.thing, s.error ?? "")
          :
            `${s.thing}: not finished yet. Baoboo tries again at its next start. To try now, run:\n  baoboo migrate\nIf it keeps failing, to see why, run:\n  baoboo doctor${s.error ? `\n  Details: ${s.error}` : ""}`,
      );
    if (s.outcome === "unavailable") out(MIGRATE_SENTENCES.waits(s.thing));
    if (s.outcome === "done" && s.shown && s.error)
      out(MIGRATE_SENTENCES.couldNotFinish(s.thing, s.error));
    if (s.outcome === "blocked") out(`${s.thing}: waits for another part of the update.`);
  }
  if (!installer) for (const l of reviewLines(o.home)) out(l);
  if (r.state === "complete") {
    out("Baoboo's data on this computer is up to date.");
    return r.steps.some((s) => s.outcome === "failed" || s.outcome === "blocked") ? 1 : 0;
  }
  if (!installer)
    out(
      "The update is not finished yet. Baoboo tries again at its next start. To try now, run:\n  baoboo migrate",
    );
  return 1;
}

export function reviewLines(home: string): string[] {
  const j = readJournal(home);
  if (j.kind !== "ok") return [];
  const unread = unreadReview(j.record, reviewReadSeq(home));
  if (!unread.length) return [];
  return [
    "What the update changed on this computer:",
    ...unread.map((e) => `  - ${e.text}`),
    "When you have read this, run:",
    "  baoboo migrate --done",
  ];
}

export function migrationStatusLines(home: string): string[] {
  const lines: string[] = [];
  const dv = readDataVersion(home, versionInfo().version);
  if (dv.kind !== "ok") return lines;
  if (dv.record.state === "migrating")
    lines.push("Baoboo is finishing an update on this computer.");
  const j = readJournal(home);
  for (const [id, s] of Object.entries(dv.record.steps)) {
    const js = j.kind === "ok" ? j.record.steps[id] : undefined;
    if (s.failures >= SHOW_AFTER_FAILURES)
      lines.push(MIGRATE_SENTENCES.couldNotFinish(js?.thing ?? id, js?.error ?? "unknown error"));
    else if (s.state === "unavailable") lines.push(MIGRATE_SENTENCES.waits(js?.thing ?? id));
  }
  return [...lines, ...reviewLines(home)];
}

function showBackup(home: string, out: Out): number {
  const dir = path.join(home, MIGRATION_DIR);
  let names: string[] = [];
  try {
    names = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("backup-"))
      .map((e) => e.name)
      .sort();
  } catch {
  }
  const schemas = listSchemaBackups(home);
  if (!names.length && !schemas.length) {
    out("Baoboo found no update backups on this computer.");
    return 0;
  }
  out(
    "Backups of Baoboo's data on this computer (never restored by themselves). Baoboo may clear old backups during update cleanup once they're at least 30 days old:",
  );
  for (const b of schemas) {
    const release = releaseOfDataVersion(b.version);
    out(
      b.usable
        ? `  ${b.dir}  (to go back to it, stop Baoboo, run this, then install that release:)\n    baoboo restore-data ${release ?? b.version}`
        : `  ${b.dir}  (${b.why.replace(/ Nothing was changed\.$/, "")})`,
    );
  }
  let incomplete = false;
  for (const n of names) {
    const complete = fs.existsSync(path.join(dir, n, "manifest.json"));
    if (!complete) incomplete = true;
    out(`  ${path.join(dir, n)}${complete ? "" : "  (incomplete backup)"}`);
  }
  if (incomplete)
    out("Incomplete backup. To see what still needs to finish, run:\n  baoboo migrate --check");
  return 0;
}
