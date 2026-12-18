// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { cutUtf16 } from "@baoboo/protocol";
import path from "node:path";
import { z } from "zod";
import { readJsonRecord, writeJsonAtomic, type RecordRead } from "./data-version.js";

export const MIGRATION_DIR = "migration";
export const journalPath = (home: string): string => path.join(home, MIGRATION_DIR, "journal.json");

export const JOURNAL_STATUSES = [
  "started",
  "done",
  "quarantined",
  "unavailable",
  "failed",
  "blocked",
] as const;
export type JournalStatus = (typeof JOURNAL_STATUSES)[number];

const Iso = z.string().min(10).max(40);

export const JournalStepSchema = z
  .object({
    status: z.enum(JOURNAL_STATUSES),
    at: Iso,
    attempts: z.number().int().min(0),
    thing: z.string().max(200).optional(),
    error: z.string().max(2000).optional(),
    data: z.unknown().optional(),
  })
  .loose();
export type JournalStep = z.infer<typeof JournalStepSchema>;

export const ReviewEntrySchema = z
  .object({
    seq: z.number().int().min(1),
    at: Iso,
    kind: z.string().min(1).max(64),
    text: z.string().min(1).max(2000),
    step: z.string().max(64).optional(),
  })
  .loose();
export type ReviewEntry = z.infer<typeof ReviewEntrySchema>;

export const JournalSchema = z
  .object({
    v: z.literal(1),
    starts: z.number().int().min(0),
    steps: z.record(z.string().min(1).max(64), JournalStepSchema),
    reruns: z.array(
      z
        .object({ at: Iso, generation: z.number().int().min(1), steps: z.array(z.string()) })
        .loose(),
    ),
    review: z.array(ReviewEntrySchema),
    review_seq: z.number().int().min(0),
  })
  .loose();
export type Journal = z.infer<typeof JournalSchema>;

export const emptyJournal = (): Journal => ({
  v: 1,
  starts: 0,
  steps: {},
  reruns: [],
  review: [],
  review_seq: 0,
});

export function readJournal(home: string): RecordRead<Journal> | { kind: "newer" } {
  const first = readJsonRecord(journalPath(home), z.unknown());
  if (first.kind !== "ok") return first;
  const v = (first.record as { v?: unknown } | null)?.v;
  if (typeof v === "number" && Number.isInteger(v) && v > 1) return { kind: "newer" };
  return readJsonRecord(journalPath(home), JournalSchema);
}

export function writeJournal(home: string, j: Journal, env?: NodeJS.ProcessEnv): void {
  writeJsonAtomic(journalPath(home), JournalSchema.parse(j), { crashName: "journal", env });
}

export function addReview(
  j: Journal,
  e: { kind: string; text: string; step?: string },
  now = new Date(),
): ReviewEntry {
  const seq = ++j.review_seq;
  const entry: ReviewEntry = {
    seq,
    at: now.toISOString(),
    kind: e.kind.slice(0, 64),
    text: cutUtf16(e.text, 2000),
    ...(e.step ? { step: e.step } : {}),
  };
  j.review.push(entry);
  while (j.review.length > 200) j.review.shift();
  return entry;
}


export const reviewReadPath = (home: string): string =>
  path.join(home, MIGRATION_DIR, "review-read.json");
const ReviewReadSchema = z.object({ v: z.literal(1), seq: z.number().int().min(0) }).loose();

export function reviewReadSeq(home: string): number {
  const r = readJsonRecord(reviewReadPath(home), ReviewReadSchema);
  return r.kind === "ok" ? r.record.seq : 0;
}

export function markReviewRead(home: string, seq: number, env?: NodeJS.ProcessEnv): void {
  writeJsonAtomic(reviewReadPath(home), { v: 1, seq }, { crashName: "review-read", env });
}

export const unreadReview = (j: Journal, readSeq: number): ReviewEntry[] =>
  j.review.filter((e) => e.seq > readSeq);
