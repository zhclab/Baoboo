// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { ASK_REPORT_EVERY_MS, ASK_REPORT_FRESH_MS } from "../ask-rule/index.js";
import type { Store } from "../core/store.js";

const K_LAST = "permfix5.index_report";

export type StopsSent = "sent" | "unreadable" | "too_many" | "not_asked";

const Outcome = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sent"),
    at: z.number().int(),
    stops: z.enum(["sent", "unreadable", "too_many", "not_asked"]),
  }),
  z.object({ kind: z.literal("skipped"), at: z.number().int(), why: z.string().max(100) }),
  z.object({ kind: z.literal("failed"), at: z.number().int(), error: z.string().max(300) }),
  z.object({ kind: z.literal("broke"), at: z.number().int(), error: z.string().max(300) }),
]);
export type IndexReportOutcome = z.infer<typeof Outcome>;

export function recordIndexReport(
  store: Pick<Store, "setKv"> | undefined,
  o: IndexReportOutcome,
): void {
  try {
    const kept =
      o.kind === "failed" || o.kind === "broke" ? { ...o, error: o.error.slice(0, 300) } : o;
    store?.setKv(K_LAST, JSON.stringify(kept));
  } catch {
  }
}

export function readIndexReport(store: Pick<Store, "getKv">): IndexReportOutcome | undefined {
  const raw = store.getKv(K_LAST);
  if (raw === undefined) return undefined;
  try {
    const p = Outcome.safeParse(JSON.parse(raw));
    return p.success ? p.data : undefined;
  } catch {
    return undefined;
  }
}

function ago(ms: number): string {
  if (ms < 60_000) return "just now";
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

const every = `${Math.round(ASK_REPORT_EVERY_MS / 60_000)} minutes`;
const LEAD = "Telling Baoboo who can ask:";

function skippedLine(why: string): string {
  if (why === "grants_file_missing" || why === "grants_file_empty")
    return `${LEAD} not sent, because nobody has a sharing level on this computer yet. To allow people, run:\n  baoboo allow --level ask`;
  if (why === "no_binding")
    return `${LEAD} not sent, because no conversation is shared from this computer. To share one, run:\n  baoboo share`;
  if (why.startsWith("grants_file_"))
    return `${LEAD} not sent, because the sharing file on this computer can't be trusted right now (see above). It is sent again once that is fixed.`;
  return `${LEAD} not sent, because this copy of Baoboo can't keep sharing levels. Install Baoboo again on this computer.`;
}

export function indexReportLines(o: IndexReportOutcome | undefined, now: number): string[] {
  if (!o)
    return [
      `${LEAD} this computer hasn't done it yet. Open Baoboo on this computer and leave it running; it tells Baoboo once it connects.`,
    ];
  const when = ago(Math.max(0, now - o.at));
  const old = now - o.at >= ASK_REPORT_FRESH_MS;
  const stale = old
    ? [
        `That was too long ago for Baoboo to rely on. Open Baoboo on this computer and leave it running; it tells Baoboo every ${every}.`,
      ]
    : [];
  if (o.kind === "skipped") return [`${skippedLine(o.why)} (checked ${when})`, ...stale];
  if (o.kind === "failed")
    return [
      `${LEAD} tried ${when}, but it didn't get through (${o.error}). Check that this computer is online; it tries again every ${every}.`,
      ...stale,
    ];
  if (o.kind === "broke")
    return [
      `${LEAD} couldn't put the list together ${when} (${o.error}). If this keeps happening, install Baoboo again on this computer.`,
      ...stale,
    ];
  if (o.stops === "unreadable")
    return [
      `${LEAD} sent ${when}, but without the people and groups stopped here: this computer can't read that list. Until it can, Baoboo can't promise anyone a yes. Install Baoboo again on this computer.`,
      ...stale,
    ];
  if (o.stops === "too_many")
    return [
      `${LEAD} sent ${when}, but without the people and groups stopped here: there are too many to send (more than 500 people or 200 groups). Until there are fewer, Baoboo can't promise anyone a yes.`,
      ...stale,
    ];
  return [
    `${LEAD} sent ${when}. It is sent again every ${every} while Baoboo runs here.`,
    ...stale,
  ];
}
