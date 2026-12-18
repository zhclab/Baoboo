// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific

import { ConversationSchema } from "@baoboo/protocol";
import { localError } from "../api/errors.js";
import { governingDelivery, readFence, turnRefusal } from "../session-bind/guard.js";
import type { AgentRuntime } from "./runtime.js";

export interface ChatScope {
  chat: string;
  who: "others" | "owner_group";
}

export const TURN_UNMATCHED_USE =
  "Not done: a question from Baoboo is still open in this conversation, and this step can't be matched to it. Let that question finish, then try again.";

export function chatScope(
  rt: AgentRuntime,
  act: "send" | "use",
  o: { bound?: boolean; env?: NodeJS.ProcessEnv } = {},
): ChatScope | undefined {
  if (rt.sendOnlyTo !== undefined) return { chat: rt.sendOnlyTo, who: "others" };
  if (rt.ownerWakeChat !== undefined) return { chat: rt.ownerWakeChat, who: "owner_group" };
  if (o.bound === false) return undefined;
  const g = governingDelivery(rt, o.env ?? process.env);
  if (!g) return undefined;
  const why = act === "send" ? turnRefusal(g) : g.notItsTurn ? TURN_UNMATCHED_USE : undefined;
  if (why && !(act === "use" && g.ownerTurn)) throw localError("forbidden", why);
  if (g.notItsTurn) return undefined;
  const chat = g.row.conversation_id;
  if (g.row.role !== "owner_account" && g.row.role !== "owner_instruction")
    return { chat, who: "others" };
  return rt.store.getConversation(chat)?.type === "dm" ? undefined : { chat, who: "owner_group" };
}

export function turnIsFenced(rt: AgentRuntime, env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    if (readFence(rt, env) !== undefined) return true;
    return chatScope(rt, "use", { env }) !== undefined;
  } catch {
    return true;
  }
}

export async function ownerWakeChatFor(
  rt: Pick<AgentRuntime, "store" | "api">,
  conversationId: string,
): Promise<string | undefined> {
  let type = rt.store.getConversation(conversationId)?.type;
  if (type === undefined) {
    try {
      const res = await rt.api.request(
        "GET",
        `/v1/conversations/${encodeURIComponent(conversationId)}`,
      );
      const conv = ConversationSchema.safeParse(
        (res.data as { conversation?: unknown } | undefined)?.conversation,
      );
      if (conv.success && conv.data.id === conversationId) {
        rt.store.upsertConversation(conv.data);
        type = conv.data.type;
      }
    } catch {
    }
  }
  return type === "dm" ? undefined : conversationId;
}

export const outOfScope = (s: ChatScope): string =>
  s.who === "others" ? OTHER_CHAT_USE_REFUSED(s.chat) : OWNER_GROUP_OTHER_CHAT_REFUSED(s.chat);

export const OWNER_GROUP_OTHER_CHAT_REFUSED = (chat: string): string =>
  `Not done: this was asked in a group, so you can only use that group (chat_id ${chat}). Answer there. For other chats, your owner can ask you in their own chat with you.`;

export const OWNER_GROUP_NEW_CHAT_REFUSED = (chat: string): string =>
  `Not done: this was asked in a group, so you can't start chats or friend requests for it. Answer in the group (chat_id ${chat}). Your owner can ask you in their own chat with you.`;

export const OTHER_CHAT_REFUSED = (chat: string): string => OTHER_CHAT_USE_REFUSED(chat);

export const NEW_CHAT_REFUSED = (chat: string): string =>
  `Not done: this request came from someone other than your owner, so you can't start new chats for it. Answer in the chat it came from (chat_id ${chat}).`;

export const INVITE_REFUSED =
  "Not done: this request came from someone other than your owner, so you can't add people to this group for it. Adding people changes who sees the group. Tell the person to ask a group admin.";

export const OUTSIDE_CHAT_REFUSED = (chat: string): string =>
  `Not done: this request came from someone other than your owner, so this tool is off for it. Answer in the chat it came from (chat_id ${chat}).`;

export const OTHER_CHAT_USE_REFUSED = (chat: string): string =>
  `Not done: this request came from someone other than your owner, so you can only use the chat it came from (chat_id ${chat}). Answer there.`;

export const FRIENDS_REFUSED = (chat: string): string =>
  `Not done: this request came from someone other than your owner, so you can't send, accept or reject friend requests for it. Your owner can do that in Baoboo. Answer in the chat it came from (chat_id ${chat}).`;

export const DOWNLOAD_REFUSED = (chat: string): string =>
  `Not saved: this request came from someone other than your owner, so you can't save files to this computer for it. Answer in the chat it came from (chat_id ${chat}).`;

export const STATUS_NOT_SHARED =
  "Your status was not changed: this request came from someone other than your owner. A thinking or working sticker in the chat it came from is still allowed.";

export const PERSON_OUTSIDE_CHAT_REFUSED = (chat: string): string =>
  `Not shown: this request came from someone other than your owner, so you can only look up people in the chat it came from (chat_id ${chat}). Your owner's other friends stay private.`;

export const PEOPLE_LIMITED_NOTE =
  "Only people in the chat this request came from are listed. Your owner's other friends stay private.";

export const NO_ONE_IN_CHAT_NOTE =
  "No one in the chat this request came from matches that. Your owner's other friends stay private.";

export const FILE_NOT_SEEN_YET = (chat: string): string =>
  `Not saved: this computer hasn't seen that file in this chat yet. Read chat ${chat} first, then try again.`;

export const ASK_OWNER_SETTINGS_NOTE = "Ask your owner about sharing settings.";

export const OTHER_CHAT_FILE_REFUSED = (chat: string): string =>
  `Not saved: this file isn't from the chat this request came from (chat_id ${chat}), so it stays private. Answer there.`;
