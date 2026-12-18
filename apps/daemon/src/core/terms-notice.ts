// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { addReview, emptyJournal, readJournal, writeJournal } from "./migrate/journal.js";
import type { Store } from "./store.js";

export const TERMS_NOTICE_KEY = "terms_notice_until";
export const TERMS_LAST_DAYS_MS = 3 * 86_400_000;
export const TERMS_REVIEW_KIND = "terms_notice";

export function localMoment(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}

export function termsNoticeSentence(until: string, timeZone?: string): string {
  return `New Terms: open heybaoboo.com and accept them by ${localMoment(until, timeZone)}, or your AIs stop answering.`;
}

export function pendingTermsEnd(store: Store, now: Date): string | undefined {
  const v = store.getKv(TERMS_NOTICE_KEY);
  if (!v || Number.isNaN(Date.parse(v))) return undefined;
  return Date.parse(v) > now.getTime() ? v : undefined;
}

export function termsStatusLine(store: Store, now: Date, timeZone?: string): string | undefined {
  const until = pendingTermsEnd(store, now);
  return until ? termsNoticeSentence(until, timeZone) : undefined;
}

export function noteTermsNotice(
  o: { store: Store; home?: string; now?: Date; timeZone?: string; env?: NodeJS.ProcessEnv },
  until: string | undefined,
): void {
  const now = o.now ?? new Date();
  if (!until || Number.isNaN(Date.parse(until))) {
    if (o.store.getKv(TERMS_NOTICE_KEY)) o.store.setKv(TERMS_NOTICE_KEY, "");
    return;
  }
  if (o.store.getKv(TERMS_NOTICE_KEY) !== until) o.store.setKv(TERMS_NOTICE_KEY, until);
  if (!o.home || Date.parse(until) <= now.getTime()) return;
  const last3 = Date.parse(until) - now.getTime() <= TERMS_LAST_DAYS_MS;
  const j = readJournal(o.home);
  if (j.kind !== "ok" && j.kind !== "absent") return;
  const journal = j.kind === "ok" ? j.record : emptyJournal();
  const phase = last3 ? "last3" : "first";
  const step = `${phase}-${until}`;
  const legacyStep = `${phase}-${until.split("T", 1)[0]}`;
  if (
    journal.review.some(
      (e) => e.kind === TERMS_REVIEW_KIND && (e.step === step || e.step === legacyStep),
    )
  )
    return;
  addReview(
    journal,
    { kind: TERMS_REVIEW_KIND, step, text: termsNoticeSentence(until, o.timeZone) },
    now,
  );
  writeJournal(o.home, journal, o.env);
}
