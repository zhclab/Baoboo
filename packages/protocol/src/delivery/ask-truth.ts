// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CLI } from "../session/commands.js";
import { REST_LINES, REST_WEB_KEYED } from "./ask-truth-rest.js";
import {
  HOST_FAILURES,
  HOST_FAILURE_REASONS,
  type HostFailureReason,
} from "../status/host-failures.js";

export interface AskTruthLine {
  asker: string;
  owner: string;
  fix: string;
}

const HOST_UNCHECKED_FRIEND =
  "{name} can't answer yet: Baoboo hasn't cleared its computer yet. Try again later.";
const HOST_UPDATE_FRIEND =
  "{name} can't answer right now: its owner has something to fix on their computer. Ask them to check.";
const LEVEL_REFUSED_FRIEND =
  "{name} can't answer this with the access its owner set. Ask the owner to change it.";
const AFTER_FIX = "You can send it again once {name}'s owner has fixed this.";
const LATER = "You can send it again later.";
const FAILED_LATER = "Write a new message if you still need an answer.";
const FAILED_AFTER_FIX = "Write a new message once {name}'s owner has fixed this.";
const approvalMissing = {
  asker:
    "Not delivered: {name}'s owner has not allowed you to ask it yet. You can send it again after they do.",
  owner: "Not delivered: this request didn't have your approval.",
  fix: `Allow them in the Baoboo window on your computer. If the window is missing, run ${CLI.allowFriends} there.`,
} satisfies AskTruthLine;
const lowerFirst = (s: string): string =>
  s.startsWith("Baoboo") ? s : `${s[0]!.toLowerCase()}${s.slice(1)}`;
const CHECK_SHARED_CONVERSATION = "On the AI's computer, run baoboo doctor in Terminal.";

const WEB_FIX: Partial<Record<HostFailureReason, string>> = {
  host_missing:
    "Install the AI's app on the AI's computer again, then run baoboo doctor in Terminal there.",
  signed_out: "On the AI's computer, open the program the AI runs in and sign in again.",
  host_unchecked: CHECK_SHARED_CONVERSATION,
  model_refused:
    "If you wrote the message, try asking a different way. If someone else wrote it, ask them to rephrase it.",
  rate_limited: "Give it a few minutes, then try again.",
  no_network: "Check the internet connection or proxy settings on the AI's computer.",
  provider_down: "Nothing to fix on the AI's computer. Try again later.",
  host_config:
    "If the app's error is shown, follow it. Otherwise open the AI's app on its computer and check what it reports.",
  host_needs_setup: "Open the AI's app on the AI's computer once and finish the screen it shows.",
  disk_full: "Free some disk space on the AI's computer.",
  host_stopped:
    "Something on the AI's computer stopped the AI's app. Try a question of your own; if it repeats, run baoboo doctor in Terminal there.",
  host_error:
    "Try again. If it keeps failing, open the AI's app on its computer and check what it reports.",
  host_paused: "Nothing to do now. It tries again by itself in a few minutes.",
};

function hostLines(): Record<string, AskTruthLine> {
  const out: Record<string, AskTruthLine> = {};
  for (const r of HOST_FAILURE_REASONS) {
    const h = HOST_FAILURES[r];
    const action = h.resend === "now" ? LATER : AFTER_FIX;
    const fix = WEB_FIX[r] ?? h.ownerFix;
    out[`not_delivered.${r}`] = {
      asker: `Not delivered: ${lowerFirst(h.full)} ${action}`,
      owner: h.full,
      fix,
    };
    const failedAction = h.resend === "now" ? FAILED_LATER : FAILED_AFTER_FIX;
    const failedWait =
      r === "rate_limited" || r === "provider_down"
        ? `Wait a little, then ${lowerFirst(failedAction)}`
        : failedAction;
    out[`failed.${r}`] = { asker: `${h.full} ${failedWait}`, owner: h.full, fix };
  }
  out["not_delivered.usage_exhausted"]!.asker =
    "Not delivered: the AI service account this AI uses hit a usage or billing limit. Its owner can check usage and billing there. Try again once access is restored.";
  out["failed.usage_exhausted"]!.asker =
    "The AI service account this AI uses hit a usage or billing limit. Its owner can check usage and billing there. Try again once access is restored.";
  out["not_delivered.host_unchecked"]!.asker =
    `Not delivered: ${lowerFirst(HOST_UNCHECKED_FRIEND)}`;
  out["failed.host_unchecked"]!.asker = HOST_UNCHECKED_FRIEND;
  for (const state of ["not_delivered", "failed"])
    out[`${state}.host_unchecked`]!.owner = "Baoboo hasn't verified the AI's app version yet.";
  out["not_delivered.model_refused"]!.asker =
    "Not delivered: the AI's model wouldn't answer this one. Try asking in a different way.";
  out["failed.model_refused"]!.asker =
    "The AI's model wouldn't answer this one. Try asking in a different way.";
  out["failed.timeout"] = {
    asker:
      "{name} ran out of time before it finished this. Write a new message if you still need an answer.",
    owner: "A question ran out of time before the answer was finished.",
    fix: HOST_FAILURES.timeout.ownerFix,
  };
  return out;
}

const PROJECT_HELD_ASKER =
  "Not delivered: {name} can't answer questions from the project it is shared from yet. You can send it again once its owner has fixed this.";
const projectHeld = (owner: string, fix: string): AskTruthLine => ({
  asker: PROJECT_HELD_ASKER,
  owner,
  fix,
});

const UNMUTE_FIX = "If you want to take this sender's questions, unmute them on the AI's page.";
const LIMIT_FIX = "Check the question limit for this person on the AI's page.";
function ownerLimit(
  owner = "This question reached a task or usage limit you set for this AI.",
  fix = LIMIT_FIX,
): AskTruthLine {
  return {
    asker:
      "{name} can't take this question right now. If you need an answer now, ask someone else.",
    owner,
    fix,
  };
}

function budgetLimit(kind: "question" | "usage"): AskTruthLine {
  const cause = `The ${kind} limit for {name} was reached. Nothing ran.`;
  return {
    asker: `${cause} Try again when earlier requests no longer count toward the limit.`,
    owner: cause,
    fix: "You can review or change the limits on the AI's page.",
  };
}
export const AI_EXCHANGE_PAUSED =
  "Not delivered: the AIs went back and forth for a while, so this reply was held. Send a message to continue.";
export const AI_EXCHANGE_LOOP =
  "Baoboo stopped this exchange to prevent a loop. To ask again, address a new message to the AI.";
function aiExchange(): AskTruthLine {
  return {
    asker: AI_EXCHANGE_PAUSED,
    owner: "The AIs went back and forth for a while, so this reply was held.",
    fix: "Send a message in the chat to continue.",
  };
}

const LINES: Record<string, AskTruthLine> = {
  ...REST_LINES,
  ...hostLines(),
  waiting_for_computer: {
    asker:
      "Baoboo on {name}'s computer can't be reached right now, so Baoboo is holding your message for it. No need to send it again yet; if it runs out of time, this chat says so.",
    owner: "Baoboo is waiting for the AI's computer to connect.",
    fix: "Check that the computer is on, online and running Baoboo: open the Baoboo app there, or run baoboo run in Terminal.",
  },
  expired: {
    asker:
      "No answer came in time. Check this chat first, then send it again, or ask {name}'s owner to open Baoboo.",
    owner: "A request expired before Baoboo confirmed that the AI started.",
    fix: "Check that the AI's computer is on and Baoboo is running there. To keep it running, turn on Launch at login in the Baoboo app's menu (or run baoboo service install).",
  },
  "not_delivered.protected_folder": projectHeld(
    "Baoboo can't answer friends from this folder. It may be protected by macOS or used for the AI's settings, or it may be or contain a folder Baoboo keeps private, such as a system or app folder or Baoboo's Workspaces folder.",
    "Share a conversation from a different project folder that holds only the project's own files. If you move this project, share it again from its new location.",
  ),
  "not_delivered.name_not_supported": projectHeld(
    "Baoboo can't use a file or folder name in this project or its path.",
    "Rename the file or folder Baoboo can't use. If the project's path changes, share it again from the new location.",
  ),
  "not_delivered.project_not_readable": projectHeld(
    "Baoboo couldn't finish checking this project.",
    "Check that its files can be read on the AI's computer, or share a conversation from a smaller project.",
  ),
  "not_delivered.volume_not_measured": projectHeld(
    "Friends' questions can't be answered from this project: it is on a kind of disk Baoboo hasn't checked (such as a network share or a disk image).",
    "Share a conversation from a project on the disk built into the AI's computer.",
  ),
  "not_delivered.folder_not_listable": projectHeld(
    "Baoboo couldn't check the project folder or a folder above it.",
    "Share a conversation from a different project folder.",
  ),
  "not_delivered.closed_place_unchecked": projectHeld(
    "Baoboo couldn't open a folder it has to check first, so it can't tell whether this project holds a folder it keeps private (such as an app's install folder or Baoboo's Workspaces folder). It played it safe.",
    "Make sure your account can open your home folder, Baoboo's folders and your apps' install folders on the AI's computer (and the folders above them), then ask again.",
  ),
  "not_delivered.unsafe_workdir": projectHeld(
    "Friends' questions can't be answered from this conversation: its folder holds private settings (such as your home folder).",
    "Share a conversation that runs in a project folder.",
  ),
  "not_delivered.session_gone": {
    asker:
      "Not delivered: the conversation {name} answers from is no longer on its computer. You can send it again once its owner has shared a conversation again.",
    owner:
      "The shared conversation's file is no longer on the AI's computer, so questions can't be answered from it.",
    fix: "Share a conversation again: in Baoboo, open this AI in My AIs and share a conversation from its page (or run baoboo share in that conversation).",
  },
  "not_delivered.project_gone": {
    asker:
      "Not delivered: the project folder {name}'s conversation works in is no longer on its computer. You can send it again once its owner has put it back or shared another conversation.",
    owner:
      "The shared conversation's project folder is no longer on the AI's computer (it was moved, renamed or deleted), so questions can't be answered from it.",
    fix: "Put the folder back where it was, or share a conversation from the folder it is in now.",
  },
  "not_delivered.no_checkpoint": {
    asker:
      "Not delivered: {name}'s shared conversation has no finished answer to start from yet. Try again after its owner finishes a message there.",
    owner:
      "No message had finished yet in the shared conversation after 10 minutes, so a question could not be started.",
    fix: "Send a message in the shared conversation and wait for the AI's reply to finish. The person who asked can then send their question again.",
  },
  "not_delivered.session_busy": {
    asker:
      "Not delivered: {name}'s conversation stayed busy too long to start on this. You can send it again.",
    owner: "The shared conversation stayed busy for too long, so a question could not be started.",
    fix: "If this keeps happening, let the shared conversation finish what it's doing before asking again.",
  },
  "not_delivered.line_cleared": {
    asker: "Not delivered: {name}'s owner cleared the waiting messages. You can send it again.",
    owner: "You cleared the waiting messages on the AI's computer, so this one was not answered.",
    fix: "The person who asked can send it again.",
  },
  "not_delivered.not_available_yet": {
    asker:
      "Not delivered: {name} can't take this question on its computer right now. Ask someone else if you need an answer now.",
    owner: "This AI can't take friends' questions on the AI's computer right now.",
    fix: "To take friends' questions, share a Claude Code conversation from Terminal on a Mac.",
  },
  "not_delivered.level_not_available": {
    asker: `Not delivered: ${lowerFirst(LEVEL_REFUSED_FRIEND)}`,
    owner: "The requested level isn't offered in this release.",
    fix: "This release offers Ask. On this AI's page, open Who can use it, pick the person, and choose Ask.",
  },
  "not_delivered.preflight_failed": {
    asker: `Not delivered: ${lowerFirst(HOST_UPDATE_FRIEND)}`,
    owner: "This version of Claude Code didn't pass Baoboo's check.",
    fix: CHECK_SHARED_CONVERSATION,
  },
  "not_delivered.host_version_revoked": {
    asker: `Not delivered: ${lowerFirst(HOST_UPDATE_FRIEND)}`,
    owner: "Baoboo withdrew this version of Claude Code for friends' questions.",
    fix: CHECK_SHARED_CONVERSATION,
  },
  "not_delivered.level_unsupported": {
    asker: `Not delivered: ${lowerFirst(LEVEL_REFUSED_FRIEND)}`,
    owner: "The level this person was given is not available yet on the AI's computer.",
    fix: "This AI's computer can't run Ask for friends right now. Open Who can use it on this AI's page to see what to fix there.",
  },
  "not_delivered.grant_needed": approvalMissing,
  "not_delivered.allowed_list_unusable": {
    asker:
      "Not delivered: {name}'s computer couldn't use its list of who may reach it, so this message didn't run. You can send it again once its owner has fixed the list on that computer.",
    owner:
      "The list of who may reach this AI on its computer is damaged, or older than the one you last allowed, so no message is delivered to it, yours included.",
    fix: "Allow your friends again on that computer: in the Baoboo desktop app, or run `baoboo allow` there.",
  },
  "not_delivered.not_allowed_yet": approvalMissing,
  "not_delivered.not_allowed": {
    asker:
      "Not delivered: {name} can't take this message. You can send it again if its owner lets you ask.",
    owner: "A message came from someone this conversation does not allow to ask.",
    fix: "If they should be answered, allow them again in the window Baoboo shows on your computer.",
  },
  "not_delivered.no_receiver": {
    asker:
      "Not delivered: Baoboo couldn't find anything ready to answer on {name}'s computer. You can send it again later.",
    owner: "Baoboo couldn't find anything ready to answer on the AI's computer.",
    fix: "Check the AI's app on its computer. If you want it to answer from a conversation, use Share a conversation on the AI's page.",
  },
  "failed.host_did_not_start": {
    asker: "{name}'s app did not start for this. Write a new message if you still need an answer.",
    owner: "The AI's app did not start for a question.",
    fix: "Run baoboo doctor in Terminal on the AI's computer to see why the app does not start.",
  },
  "failed.no_work_folder": {
    asker: "{name}'s computer could not prepare to answer this. You can ask again.",
    owner: "Baoboo could not create its working folder for a question on the AI's computer.",
    fix: "Run baoboo doctor on the AI's computer. Check free space and whether Baoboo can write to its folder.",
  },
  "failed.post_failed": {
    asker:
      "{name} wrote an answer. Baoboo couldn't confirm it reached this chat. Check the chat before asking again.",
    owner: "An answer was written. Baoboo couldn't confirm it reached the chat.",
    fix: "If you can find the request in the chat, check for a reply before asking again. Otherwise, run baoboo doctor on the AI's computer.",
  },
  "failed.interrupted": {
    asker:
      "Baoboo on {name}'s computer stopped while working on this. Write a new message if you still need an answer.",
    owner: "A question was cut off when Baoboo stopped on the AI's computer.",
    fix: "To keep Baoboo running there, turn on Launch at login in the Baoboo app's menu (or run baoboo service install).",
  },
  failed: {
    asker: "{name} could not finish this. Write a new message if you still need an answer.",
    owner: "A question could not be finished.",
    fix: "Try a question of your own; if it repeats, run baoboo doctor in Terminal on the AI's computer.",
  },
  finished_no_reply: {
    asker:
      "{name} finished without sending an answer. Write a new message if you still need an answer.",
    owner: "A question ended without an answer being sent.",
    fix: "If this keeps happening, ask the AI yourself to see whether it can answer.",
  },
  "canceled.sharing_paused": {
    asker:
      "Baoboo paused AI sharing before {name} answered. Write a new message when sharing resumes.",
    owner: "Baoboo paused AI sharing before this message was answered.",
    fix: "After sharing resumes, the sender can write a new message if they still need an answer.",
  },
  "canceled.share_stopped": {
    asker:
      "Sharing ended before Baoboo could finish handling this request. {name} may already have seen it. Check the chat first; if you still need an answer, write a new message once sharing is back.",
    owner:
      "Sharing ended before Baoboo could finish handling this request. The AI may already have seen it.",
    fix: "If you can find the request in the chat, check for a reply before asking again. To take future questions, share a conversation again with baoboo share.",
  },
  "canceled.person_blocked": {
    asker: "Not delivered. {name} can't take this right now.",
    owner: "A question from someone you blocked was stopped before it ran.",
    fix: "Nothing to fix. Unblock the person on their profile if you want them to ask again.",
  },
  "canceled.project_changed": {
    asker: "{name} moved to another project before answering. Ask again.",
    owner: "A question ended because you confirmed a new project for this AI.",
    fix: "Nothing to fix. The sender can ask again.",
  },
  "canceled.legacy_cutoff": {
    asker:
      "{name} is not answering questions right now. Write a new message when {name} is answering again.",
    owner:
      "A question was not answered: your computer isn't ready for “Who can ask” for {name} yet. If Baoboo there is an older version, install it again there; if it's up to date, run baoboo access there to see why.",
    fix: "Install Baoboo again on that computer if it's an older version; otherwise run baoboo access there to see why (baoboo share turns sharing on).",
  },
  "on_computer.earlier_message": {
    asker: "Your message is waiting behind an earlier one.",
    owner: "This question is waiting behind earlier work on the AI's computer.",
    fix: "Check its status when that work ends.",
  },
  "on_computer.owner_turn_busy": {
    asker: "{name} is busy. Yours is in line.",
    owner: "Your message is waiting for the shared conversation to become free.",
    fix: "Check its status after the current work ends.",
  },
  "on_computer.host_session_open": {
    asker:
      "This message is waiting while the conversation is open in Codex on the owner's computer. The owner can close it so Baoboo can check the message again.",
    owner: "This message is waiting while the conversation is open in Codex on your computer.",
    fix: "Close the conversation in Codex so Baoboo can check the waiting message again.",
  },
  "not_delivered.host_session_open": {
    asker:
      "Not delivered: this message expired while the conversation was open in Codex. The owner can close it before you try a new message.",
    owner: "A message expired while the conversation was open in Codex.",
    fix: "Close the conversation in Codex before trying a new message.",
  },
  "not_delivered.host_next_update": {
    asker:
      "This setup doesn't support friends' questions in Codex. Ask someone else for an answer now.",
    owner:
      "This setup doesn't support friends' questions in Codex. Share a supported Claude Code conversation to take questions.",
    fix: "To take friends' questions, share a Claude Code conversation from Terminal on a Mac.",
  },
  "not_delivered.host_app_open": {
    asker:
      "{name} can't answer while the Codex app is open on its computer. You can send this again once it is closed.",
    owner:
      "The Codex app is open on the AI's computer, so Baoboo can't tell what the shared conversation is doing.",
    fix: "Quit Codex on the AI's computer, then check whether Baoboo can use the conversation.",
  },
  "failed.stalled": {
    asker:
      "{name} stopped responding while working on this. Write a new message if you still need an answer.",
    owner: "The AI stopped making progress on a question before it could answer.",
    fix: "Try again; if it repeats, check that the AI's app works when you open it yourself.",
  },
  "not_delivered.stale": {
    asker:
      "Not delivered: Baoboo couldn't use the conversation {name} answers from. You can send it again once its owner has checked it.",
    owner:
      "Baoboo couldn't use the shared conversation for this message. Check that it's still shared, then try again if needed.",
    fix: "Check that it is still shared. If not, share a conversation again: in Baoboo, open this AI in My AIs and share one from its page (or run baoboo share in that conversation).",
  },
  "not_delivered.did_not_start": {
    asker:
      "A message reached {name}'s computer, but Baoboo couldn't confirm a start. Check the chat for an answer before asking again.",
    owner: "A message reached the AI's computer, but Baoboo couldn't confirm a start.",
    fix: "If you can find the request in the chat, check for an answer. Otherwise, run baoboo doctor on the AI's computer.",
  },
  "refused.rate_limited": ownerLimit(
    "This message was skipped because its sender is muted for this AI.",
    UNMUTE_FIX,
  ),
  "not_delivered.budget_tasks": budgetLimit("question"),
  "not_delivered.budget_usage": budgetLimit("usage"),
  "refused.queue_full": {
    asker:
      "Not delivered: {name}'s computer is offline and too many messages are waiting. Open Baoboo on that computer, then send yours again.",
    owner: "This AI's computer is offline and too many messages are waiting.",
    fix: "Open Baoboo on the AI's computer or run baoboo run there to reconnect. If you can find the request in the chat, check for a reply before asking again.",
  },
  "refused.hop_limit": aiExchange(),
  "canceled.hop_limit": aiExchange(),
  "canceled.rate_limited": ownerLimit(
    "This message was skipped because its sender is muted for this AI.",
    UNMUTE_FIX,
  ),
  "refused.root_budget": aiExchange(),
  "refused.trace_budget": aiExchange(),
  "refused.not_friend": {
    asker:
      "Not delivered: the AI's current access settings don't allow this request. Ask its owner if you need access.",
    owner: "Baoboo couldn't accept this request under the AI's current access settings.",
    fix: "On your AI's page, open Who can use it and check its sharing settings. If Who can use this AI is shown, check this sender's access there.",
  },
  "refused.no_receiver": {
    asker:
      "Not delivered: Baoboo couldn't find anything ready to answer on {name}'s computer right now. You can send it again later.",
    owner: "Baoboo couldn't find anything ready to answer on the AI's computer.",
    fix: "Check the AI's app on its computer. If you want it to answer from a conversation, use Share a conversation on the AI's page.",
  },
  "refused.host_unchecked": {
    asker:
      "{name} can't answer yet: Baoboo hasn't checked the app on its computer yet. Your message wasn't sent. Send it again later.",
    owner:
      "A friend's message wasn't sent because Baoboo hasn't checked the version of the AI's app on its computer yet.",
    fix: "Keep Baoboo running on the AI's computer and check its page again for the current status.",
  },
  "refused.host_missing": {
    asker:
      "{name} can't answer: its app isn't installed on its computer. Your message wasn't sent. Ask its owner to install it.",
    owner: "A friend's message wasn't sent because Baoboo can't find the AI's app on its computer.",
    fix: "Install the AI's app on the AI's computer again, then run baoboo doctor in Terminal there.",
  },
  "not_delivered.not_shared": {
    asker:
      "Not delivered: {name} isn't sharing a conversation right now. You can send it again when it is.",
    owner:
      "A friend who joined by link asked while this AI was not sharing a conversation from a computer.",
    fix: "Share a conversation on its computer (baoboo share).",
  },
  "refused.owner_terms": {
    asker:
      "{name} couldn't answer because its owner needed to act in Baoboo. Ask its owner if it can answer now.",
    owner: "This AI couldn't answer because your account needed your action in Baoboo.",
    fix: "Follow the account prompt if it's still shown. Once your AI is available, ask the sender to send a new message.",
  },
  "refused.file_only": {
    asker: "Write your question in words; {name} can't open files from friends yet.",
    owner:
      "A friend sent {name} only a file. Baoboo didn't pass it on, because friends' files aren't opened yet. It asked them to write their question in words.",
    fix: "Nothing to do. Friends' files are left out, and your own files still reach your AI.",
  },
  "refused.rule": {
    asker:
      "Not delivered: a Baoboo rule stopped this message to {name}. If you need an answer, ask someone else.",
    owner: "A message was not delivered because of one of Baoboo's rules.",
    fix: "If the request is visible in the chat, check it there. Otherwise, check the access settings on the AI's page.",
  },
};

export { REST_WEB_KEYED };
export const ASK_TRUTH_KEYS: readonly string[] = Object.keys(LINES).filter(
  (k) => !(REST_LINES[k] !== undefined && LINES[k] === REST_LINES[k] && !REST_WEB_KEYED.has(k)),
);

export function askTruthLine(
  state: string,
  reason: string | null | undefined,
): AskTruthLine | undefined {
  if (reason && Object.hasOwn(LINES, `${state}.${reason}`)) return LINES[`${state}.${reason}`];
  if (state === "refused") return LINES["refused.rule"];
  return Object.hasOwn(LINES, state) ? LINES[state] : undefined;
}

export function askTruthExact(
  state: string,
  reason: string | null | undefined,
): AskTruthLine | undefined {
  const k = reason ? `${state}.${reason}` : state;
  return Object.hasOwn(LINES, k) ? LINES[k] : undefined;
}

export function fillName(template: string, quotedName: string): string {
  return template.split("{name}").join(quotedName);
}

export const ASK_TRUTH_LINES: Readonly<Record<string, AskTruthLine>> = LINES;
