// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { OWN_USE_REFUSED_OWNER_LINE } from "../own-use.js";
import { fillName } from "./ask-truth.js";
import { isResendable, refusalRepeats } from "./states.js";

export interface RepeatLine {
  asker: string;
  owner: string;
}

export const REPEAT_LINES: Record<"own_use_only" | "relay_origin_unknown" | "other", RepeatLine> = {
  own_use_only: {
    asker: "Not delivered: {name} is for its owner only. If you need an answer, ask someone else.",
    owner: OWN_USE_REFUSED_OWNER_LINE,
  },
  relay_origin_unknown: {
    asker:
      "Not run: another AI sent this, and Baoboo couldn't tell whose request it carries. The person who wants the answer can write to {name} directly.",
    owner:
      "A message another AI sent was not run: Baoboo couldn't tell whose request it carried. The person who needs the answer can write to this AI directly.",
  },
  other: {
    asker:
      "Baoboo can't retry this request to {name} from here. Check the chat for an answer before asking again, or ask the AI's owner.",
    owner: "Baoboo cannot retry this message in its current state.",
  },
};

export function repeatLineKey(reason: string): keyof typeof REPEAT_LINES {
  return refusalRepeats(reason) ? (reason as "own_use_only" | "relay_origin_unknown") : "other";
}

export function repeatSentence(reason: string, quotedName: string): string {
  return fillName(REPEAT_LINES[repeatLineKey(reason)].asker, quotedName);
}

export function repeatReasonOf(d: {
  state: string;
  reason?: string | null | undefined;
  repeat_reason?: string | undefined;
  resendable?: boolean | undefined;
  resend_paused?: boolean | undefined;
}): string | null {
  if (typeof d.repeat_reason === "string" && d.repeat_reason.length > 0) return d.repeat_reason;
  if (d.resend_paused === true) return null;
  return d.resendable === false && isResendable(d.state, d.reason ?? null) ? "unknown" : null;
}

export const RESEND_PAUSED_LINE =
  "Send again is paused after an update. Check the chat for a reply before writing a new message.";

const OFFERS_RESEND = /\bsend (it|yours) again\b|\bresend\b|\bim_resend_message\b/i;

const CHECK_FIRST = /^Check the chat for an answer before asking again\.?$/i;

export const offersResend = (text: string): boolean => OFFERS_RESEND.test(text);

export function resendPausedSentence(line: string): string {
  if (line.endsWith(RESEND_PAUSED_LINE)) return line;
  const kept = line
    .split(/(?<=[.;])\s+/)
    .filter((clause) => !OFFERS_RESEND.test(clause) && !CHECK_FIRST.test(clause))
    .join(" ")
    .trim()
    .replace(/;$/, ".");
  return kept ? `${kept} ${RESEND_PAUSED_LINE}` : RESEND_PAUSED_LINE;
}
