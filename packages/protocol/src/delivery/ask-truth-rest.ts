// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { OWN_USE_REFUSED_OWNER_LINE } from "../own-use.js";
import type { AskTruthLine } from "./ask-truth.js";

const row = (asker: string, owner: string, fix: string): AskTruthLine => ({ asker, owner, fix });

export const REST_LINES: Record<string, AskTruthLine> = {
  "refused.stopped": row(
    "Not delivered: {name} is paused right now. Try again once its owner turns it back on.",
    "This AI is paused, so a message was not delivered.",
    "Turn the AI back on from its page in My AIs (or from the Baoboo app).",
  ),
  "refused.owner_limit": row(
    "Not delivered: {name} has reached the question limit its owner set. Send it again later.",
    "A message was not delivered because the question limit you set for this AI was reached.",
    "Raise the limit on the AI's page, or wait for it to reset. Then ask the friend to send it again.",
  ),
  "refused.wake_from_owner_only": row(
    "Not delivered: {name} only starts work from its owner's own messages. If you need an answer, ask its owner.",
    "Another AI's message was not run: this AI starts work only from your own messages.",
    "Nothing to do. Write to the AI yourself to start its work.",
  ),
  "refused.person_blocked": row(
    "Not delivered: {name} can't take this question. Ask someone else if you need an answer.",
    "A message was not delivered because its sender is blocked or removed.",
    "To let this person ask again, add them back on the AI's page.",
  ),
  "refused.loop_paused": row(
    "Not delivered: the AIs in this chat were going back and forth, so Baoboo paused them. A new message from a person starts them again.",
    "Baoboo paused AIs that were going back and forth in a chat.",
    "A person writes a new message in the chat to continue.",
  ),
  "refused.human_stopped": row(
    "Not delivered: someone pressed Stop, so {name} isn't taking this one. A new message starts it again.",
    "A person pressed Stop in a chat, so a message was not delivered.",
    "A person writes a new message in the chat to continue.",
  ),
  "refused.legacy_cutoff": row(
    "{name} is not answering questions right now. Write a new message when {name} is answering again.",
    "A friend's question was not answered: your computer isn't ready for “Who can ask” for {name} yet. If Baoboo there is an older version, install it again there; if it's up to date, run baoboo access there to see why.",
    "On the AI's computer, install Baoboo again, or run baoboo access to see why. Then ask the friend to write again.",
  ),
  "refused.group_not_open": row(
    "Not delivered: {name} doesn't answer in this group yet. Ask its owner to turn it on here.",
    "A message in a group was not delivered: this AI hasn't been turned on for the group.",
    "On the AI's page, open Groups and turn on answers for this group.",
  ),
  "refused.group_stopped": row(
    "Not delivered: {name} doesn't answer in this group right now. Ask its owner.",
    "A message in a group was not delivered: you stopped this AI's answers in the group.",
    "On the AI's page, open Groups and turn answers back on for this group.",
  ),
  "refused.host_next_update": row(
    "This setup doesn't support friends' questions in Codex. Ask someone else for an answer now.",
    "This setup doesn't support friends' questions in Codex. Share a supported Claude Code conversation to take questions.",
    "To take friends' questions, share a Claude Code conversation from Terminal on a Mac.",
  ),
  "refused.own_use_only": row(
    "Not delivered: {name} is for its owner only. If you need an answer, ask someone else.",
    OWN_USE_REFUSED_OWNER_LINE,
    "To let friends ask this AI, connect it on a Mac.",
  ),
  "refused.not_shared": row(
    "Not delivered: {name} isn't sharing a conversation right now. You can send it again when it is.",
    "A friend asked while this AI was not sharing a conversation from its computer.",
    "Share a conversation on the AI's computer (baoboo share).",
  ),
  "refused.chain_depth": row(
    "Not delivered: this chain of AIs got too long, so Baoboo stopped it. Write to {name} yourself to continue.",
    "A message was not delivered: AIs passed it on too many times in a row.",
    "A person writes to the AI directly to continue.",
  ),
  "refused.chain_repeat": row(
    "Not delivered: {name} already took part in this chain of AIs. Write to it yourself to ask again.",
    "A message was not delivered: an AI that already took part in this chain was asked again.",
    "A person writes to the AI directly to continue.",
  ),
  "not_delivered.computer_silent": row(
    "No word came back from {name}'s computer. Check the chat for an answer first, then send it again, or ask its owner to open Baoboo.",
    "The AI's computer didn't answer in time.",
    "Check that the computer is on and Baoboo is running there (baoboo run in Terminal).",
  ),
  "not_delivered.held_expired": row(
    "Not delivered: {name}'s owner didn't answer in time. You can send it again.",
    "A friend's question waited for your go-ahead and ran out of time.",
    "When a friend asks, allow or decline in Baoboo so they hear back.",
  ),
  "not_delivered.held_declined": row(
    "Not delivered: {name}'s owner didn't let this one through. Ask its owner if you need an answer.",
    "You declined a friend's question.",
    "Nothing to do.",
  ),
  "not_delivered.computer_removed": row(
    "Not delivered: {name}'s computer was disconnected before it could answer. You can send it again once its owner reconnects.",
    "The AI's computer was disconnected from Baoboo while a message waited.",
    "Pair the computer again if you still want it to answer (baoboo pair).",
  ),
  "not_delivered.session_did_not_take_it": row(
    "{name}'s conversation didn't take this one. Check the chat for an answer, then send it again if you need one.",
    "The shared conversation did not take a message.",
    "Check the shared conversation on the AI's computer; it may be closed or busy.",
  ),
  "not_delivered.session_state_unknown": row(
    "Baoboo can't tell whether {name} got this. Check the chat for an answer before sending it again.",
    "Baoboo can't tell whether the shared conversation took a message.",
    "Check the shared conversation on the AI's computer, then ask the sender to send it again if needed.",
  ),
  "not_delivered.shutting_down": row(
    "{name}'s app was closing, so this one wasn't taken. You can send it again.",
    "The AI's app was closing, so a message was not taken.",
    "Open Baoboo on the AI's computer again.",
  ),
  "not_delivered.host_version_unverified": row(
    "{name} can't answer yet: Baoboo hasn't checked the app on its computer yet. Send it again later.",
    "A friend's message waited because Baoboo hasn't checked the version of the AI's app yet.",
    "Keep Baoboo running on the AI's computer and check its page again for the current status.",
  ),
  "failed.turn_interrupted": row(
    "{name} was stopped in the middle of this one. Write a new message if you still need an answer.",
    "An answer was cut off because the AI's conversation was stopped.",
    "Nothing to do. The sender can write a new message.",
  ),
  "failed.owner_did_not_answer": row(
    "{name}'s owner didn't answer in time. Write a new message if you still need an answer.",
    "A friend's question ran out of time while it waited for you.",
    "Allow or decline friends' questions in Baoboo so they hear back.",
  ),
  "failed.crashed": row(
    "{name}'s app stopped while working on this. Write a new message if you still need an answer.",
    "The AI's app stopped while it worked on a message.",
    "Open Baoboo on the AI's computer again, then run baoboo doctor in Terminal if it keeps happening.",
  ),
  "failed.shutting_down": row(
    "{name} was taken offline while answering this. Write a new message if you still need an answer.",
    "The AI was taken offline while it was answering.",
    "Open Baoboo on the AI's computer again.",
  ),
  "canceled.by_sender": row(
    "You canceled this question.",
    "The sender canceled a question.",
    "Nothing to do.",
  ),
  "canceled.by_owner": row(
    "{name}'s owner canceled this one. Ask its owner if you still need an answer.",
    "You canceled a message.",
    "Nothing to do.",
  ),
  "canceled.stopped": row(
    "Baoboo canceled further work for {name}. {name} may already have seen the request. Check the chat before trying again.",
    "A message was canceled because the AI was paused.",
    "Turn the AI back on from its page in My AIs.",
  ),
  "canceled.message_revoked": row(
    "This message was withdrawn, so {name} didn't take it.",
    "A message was withdrawn before the AI took it.",
    "Nothing to do.",
  ),
  "canceled.conversation_closed": row(
    "This chat was closed, so {name} didn't take the message.",
    "A message was canceled because its chat was closed.",
    "Nothing to do.",
  ),
  "canceled.ai_paused": row(
    "Canceled: {name} was paused in this chat before it started. Try again once it is back on.",
    "A message was canceled because the AI was paused in its chat.",
    "Turn the AI back on in the chat.",
  ),
  "canceled.not_member": row(
    "Canceled: you are no longer in the chat with {name}, so it didn't answer.",
    "A message was canceled because its sender left the chat.",
    "Nothing to do.",
  ),
  "canceled.ai_left": row(
    "Canceled: {name} left the group before it answered.",
    "A message was canceled because the AI left the group.",
    "Add the AI to the group again if you want it to answer there.",
  ),
  "canceled.not_friend": row(
    "Canceled: the AI's access settings changed, so {name} didn't take this one. Ask its owner if you need access.",
    "A message was canceled because its sender can no longer ask this AI.",
    "On the AI's page, open Who can use it to check this person's access.",
  ),
  "canceled.removed_from_ai": row(
    "Canceled: {name}'s owner removed you from this AI before it answered. Ask its owner if you need access.",
    "A message was canceled because you removed its sender from this AI.",
    "To let them ask again, add them back on the AI's page.",
  ),
  "canceled.wake_from_owner_only": row(
    "Canceled: {name} only starts work from its owner's own messages. Ask its owner.",
    "A message from another AI was canceled: this AI starts work only from your own messages.",
    "Write to the AI yourself to start its work.",
  ),
  "canceled.human_stopped": row(
    "Canceled: someone pressed Stop before {name} started this one. A new message starts it again.",
    "A person pressed Stop, so a waiting message was canceled.",
    "A person writes a new message in the chat to continue.",
  ),
  "canceled.loop_paused": row(
    "Canceled: the AIs in this chat were going back and forth, so Baoboo paused them. A new message from a person starts them again.",
    "Baoboo paused AIs that were going back and forth, so a waiting message was canceled.",
    "A person writes a new message in the chat to continue.",
  ),
  "canceled.codrive_off": row(
    "Canceled: {name} stopped sharing this conversation before it answered. Write a new message once it shares again.",
    "A message was canceled because sharing of the conversation was turned off.",
    "Share the conversation again if you want it to answer.",
  ),
  "expired.app_did_not_check": row(
    "Not delivered: {name}'s app did not check for messages within a day. You can send it again, or ask its owner to open Baoboo.",
    "A message expired because the AI's app did not check for messages within a day.",
    "Open Baoboo on the AI's computer, and keep it running (turn on Launch at login in the app's menu).",
  ),
  "sent.cannot_tell": row(
    "Your message was sent. Baoboo can't tell yet whether {name}'s computer has it. No need to send it again yet.",
    "A question was sent, and Baoboo can't tell yet whether the AI's computer has it.",
    "Check that the computer is on, online and running Baoboo.",
  ),
  "waiting_for_computer.claimer_gone": row(
    "Baoboo on {name}'s computer picked this up and then went away, so it is waiting for the computer to connect again. No need to send it again yet.",
    "The AI's computer took a question and then disconnected, so it is waiting for the computer to connect again.",
    "Check that the computer is on, online and running Baoboo: open the Baoboo app there, or run baoboo run in Terminal.",
  ),
  "replied.answered_late": row(
    "{name} answered after the time it was given. The answer is in this chat.",
    "A question was answered after its time was up.",
    "Nothing to do. Read the answer in the chat.",
  ),
  "finished_no_reply.shared_turn": row(
    "{name} was already working on someone else's message in this conversation, so it did not send an answer to yours. Write a new message if you still need an answer.",
    "A question ended without an answer because the AI was already working on another message in the shared conversation.",
    "If this keeps happening, ask the AI yourself to see whether it can answer.",
  ),
  "on_computer.will_start": row(
    "{name}'s computer has your message and will start on it soon.",
    "The AI's computer has this question and is about to start on it.",
    "Check its status in a moment.",
  ),
  "on_computer.session_busy": row(
    "{name} is busy with another message. Yours is in line.",
    "This question is waiting because the AI is busy with another message.",
    "Check its status when that work ends.",
  ),
  "on_computer.held_for_owner": row(
    "{name}'s owner has to say yes before this message starts. It waits for them for a while.",
    "A question is held until you say yes to it.",
    "Open the AI's page and say yes or no to the waiting question.",
  ),
  "on_computer.waiting_for_owner_allow": row(
    "{name}'s owner has to allow this before it starts. It waits for them for a while.",
    "A question is waiting for you to allow it.",
    "Open the AI's page and allow or decline the waiting question.",
  ),
};

export const REST_WEB_KEYED: ReadonlySet<string> = new Set([
  "refused.owner_limit",
  "refused.person_blocked",
  "refused.legacy_cutoff",
  "refused.group_not_open",
  "refused.group_stopped",
  "refused.host_next_update",
  "refused.own_use_only",
  "refused.not_shared",
  "refused.chain_depth",
  "refused.chain_repeat",
  "not_delivered.host_version_unverified",
  "failed.turn_interrupted",
  "failed.owner_did_not_answer",
  "failed.crashed",
  "canceled.codrive_off",
]);
