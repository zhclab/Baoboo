// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readDataVersion } from "./data-version.js";
import { markReviewRead, readJournal, reviewReadSeq, unreadReview } from "./journal.js";
import { SHOW_AFTER_FAILURES } from "./runner.js";

export interface MigrationNotice {
  version: string;
  changed: string[];
  failed: string[];
  seq: number;
}

const LINE_MAX = 160;
const clip = (s: string): string => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > LINE_MAX ? `${one.slice(0, LINE_MAX - 1)}…` : one;
};

export function migrationNotice(home: string, version: string): MigrationNotice | null {
  const j = readJournal(home);
  if (j.kind !== "ok") return null;
  const unread = unreadReview(j.record, reviewReadSeq(home));
  const dv = readDataVersion(home, version);
  const stillFailing = (id: string): boolean =>
    dv.kind === "ok" && (dv.record.steps[id]?.failures ?? 0) >= SHOW_AFTER_FAILURES;
  const changed = unread.filter((e) => e.kind !== "step_failed").map((e) => clip(e.text));
  const failed = unread
    .filter((e) => e.kind === "step_failed" && e.step !== undefined && stillFailing(e.step))
    .map((e) => clip(j.record.steps[e.step!]?.thing ?? e.step!));
  if (!changed.length && !failed.length) return null;
  return { version, changed, failed: [...new Set(failed)], seq: unread.at(-1)?.seq ?? 0 };
}

export function ackReview(home: string, seq?: number, env?: NodeJS.ProcessEnv): void {
  const j = readJournal(home);
  const upTo = seq ?? (j.kind === "ok" ? j.record.review_seq : 0);
  markReviewRead(home, Math.max(upTo, reviewReadSeq(home)), env);
}
