// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { TeamErrorCode } from "@baoboo/protocol";

export type TeamRefusal =
  | TeamErrorCode
  | "not_your_session"
  | "session_not_clean"
  | "not_baoboo_tool"
  | "session_talks_with_friends"
  | "codrive_on"
  | "started_by_baoboo"
  | "cannot_tell_session"
  | "unknown_member"
  | "member_offline"
  | "member_busy_too_long"
  | "not_supported_here"
  | "same_ai"
  | "unknown_task"
  | "not_your_task"
  | "too_long"
  | "bad_request";

export type TeamEnd = "done" | "failed" | "stopped" | "timed_out" | "unknown";

const name = (n: string): string => n || "That AI";

export function refusalText(r: TeamRefusal, to = ""): string {
  switch (r) {
    case "session_talks_with_friends":
    case "codrive_on":
      return "This conversation is shared through Baoboo, so it can't hand work to the owner's My team. Ask from another conversation.";
    case "session_not_clean":
      return "This conversation has had messages or files from Baoboo in it, or Baoboo can't see where it started, so it can't hand work to the owner's My team. Tell the owner to start a new conversation (run claude in a terminal) and ask from there.";
    case "not_baoboo_tool":
      return "Only Baoboo's own hand-over tool can hand work to the owner's My team, so nothing was handed over. Ask again with im_team_handover.";
    case "team_set_incomplete":
      return "The owner's My team confirmation isn't fully saved on this computer, so nothing was handed over. Tell the owner to confirm My team again in the Baoboo app.";
    case "not_your_session":
      return "This conversation is not an AI connected on this computer, so it can't hand work to the owner's My team. Ask from a conversation of a connected AI.";
    case "started_by_baoboo":
      return "Work that Baoboo started can't hand work to the owner's My team from here. Do this part yourself.";
    case "cannot_tell_session":
      return "Baoboo can't confirm which connected AI this conversation is right now, so nothing was handed over. Try again in a moment.";
    case "unknown_member":
      return "Baoboo found no AI connected on this computer with that ID. Ask the owner for its Baoboo ID (shown in My team), or pick another AI from My team.";
    case "same_ai":
      return "An AI can't hand work to itself. Do this part yourself, or pick another AI from My team.";
    case "member_offline":
      return `${name(to)} is not running on this computer right now, so nothing was handed over. Pick another AI from My team, or do this part yourself.`;
    case "member_busy_too_long":
      return `${name(to)} was busy with other team work for too long, so this hand-over was dropped. Pick another AI from My team, or do this part yourself.`;
    case "not_supported_here":
    case "host_cannot_run":
      return `Baoboo cannot run team work for ${name(to)} with the current app or computer setup, so nothing was handed over. Tell the owner, pick another AI from My team, or do this part yourself.`;
    case "no_team_grant":
    case "grant_revoked":
    case "team_owner_mismatch":
    case "team_device_mismatch":
    case "team_computer_mismatch":
    case "grant_expired":
    case "grant_not_yet_valid":
    case "origin_not_local":
      return `Baoboo could not authorize this hand-over to ${name(to)} under the owner's My team settings, so nothing was handed over. Tell the owner to check My team in the Baoboo app, and continue with work this run can do.`;
    case "team_stopped":
      return "This work or your whole team was stopped, so nothing was handed over. Do what you can yourself, and tell the owner they can check My team in the Baoboo app.";
    case "team_needs_check":
      return "The owner's My team needs a quick check before it can work again. Tell the owner to confirm it in the Baoboo app.";
    case "team_store_unavailable":
    case "friend_store_unavailable":
    case "revocation_invalid":
    case "not_own_document":
      return `Baoboo can't read ${name(to)}'s team settings right now, so nothing was handed over. Try again in a moment; if it keeps happening, tell the owner to check My team in the Baoboo app.`;
    case "hop_limit":
      return "This work has already been passed on as many times as My team allows, so it can't be passed on again. Do what you can yourself, and say in your result what is left unassigned.";
    case "already_on_chain":
      return `${name(to)} is already working on this request, so it can't be asked again inside it. Do this part yourself, or pick another AI from My team.`;
    case "daily_limit":
      return "My team has reached its 100 hand-overs in the last 24 hours, so this work stayed unassigned. Tell the requester it can be handed over later, or do this part yourself.";
    case "not_allowed":
      return "This hand-over is not allowed right now: the work has reached its 4 hour limit, or My team's settings don't allow it. Do what you can yourself, or tell the owner to check My team in the Baoboo app.";
    case "unknown_task":
      return "There is no team task with that id here. Use the task id from your own hand-over.";
    case "not_your_task":
      return "Only the conversation or team run that handed over this work can read it. Use the task id from that hand-over.";
    case "too_long":
      return "The request is too long for a hand-over. Shorten it to 8,000 UTF-16 code units or fewer and try again.";
    case "invalid_team_context":
    case "bad_request":
      return "Baoboo couldn't make this hand-over. Check the AI's Baoboo ID in `to` and the request text, then try again.";
  }
}

export function startedLine(worker: string, asker: string, root: "owner" | "team"): string {
  return root === "owner"
    ? `${name(worker)} started · asked by ${name(asker)} for you`
    : `${name(worker)} started · asked by ${name(asker)}`;
}

export function queuedLine(worker: string): string {
  return `${name(worker)} has other team work running; this request waits its turn`;
}

export function endLine(worker: string, end: TeamEnd, why?: string): string {
  switch (end) {
    case "done":
      return `${name(worker)} finished`;
    case "stopped":
      return `${name(worker)} stopped${why ? `: ${why}` : ""}`;
    case "timed_out":
      return `${name(worker)} ran out of time and was stopped`;
    case "unknown":
      return `${name(worker)} ended, but Baoboo can't tell whether the work was finished${why ? ` (${why})` : ""}. Check the project folder before you rely on it.`;
    case "failed":
      return `${name(worker)} couldn't finish${why ? `: ${why}` : ""}`;
  }
}

export function resultNote(worker: string, taskId: string, end: TeamEnd): string {
  const head =
    end === "done"
      ? `${name(worker)} finished its run. Read its result before you report what it completed.`
      : end === "unknown"
        ? `${name(worker)} ended, but Baoboo can't tell whether it finished.`
        : `${name(worker)} could not finish the work you handed over.`;
  return `[Baoboo · My team] ${head} Call im_team_result with task_id ${taskId} to read it.`;
}

export const STOP_REASON = {
  owner: "the owner stopped My team",
  removed: "it was removed from My team",
  killed: "the owner stopped this AI",
  chain: "the work it belonged to was stopped",
  root_time: "the work reached its 4 hour limit",
  engine_gone: "its program stopped",
  supervisor: "the background program stopped",
} as const;
