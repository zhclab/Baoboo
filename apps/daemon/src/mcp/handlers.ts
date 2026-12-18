// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { maskChatText, SHORTENED_NOTE, fitText } from "../api/outgoing.js";
import { fileScanRefusal, scanFileForOthers } from "./file-scan.js";
import {
  servedRecord,
  transfer,
  TRANSFER_DEFAULTS,
  uploadStored,
  type TransferOptions,
} from "./transfer.js";
import { UploadPartsResponseSchema, cleanVisibleText, countMaskMarks } from "@baoboo/protocol";
import { actionAllowed } from "../session-bind/grants-gate.js";
import {
  HeldContentChanged,
  heldContentShaFd,
  heldContentShaOf,
} from "../session-bind/held-content.js";
import { peerAdmission } from "../core/peer-admission.js";
import { KIND_LABEL, memberCards, resolveTextMentions } from "./members.js";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  ActorRefSchema,
  ConversationSchema,
  LIMITS,
  MessageSchema,
  ReadMessageSchema,
  formatBaobooId,
  messageForModel,
  profileBioForModel,
  type MessageForModel,
  parseBaobooId,
  MCP_TOOLS,
  type ActorRef,
  type Conversation,
  type Message,
  type McpToolName,
} from "@baoboo/protocol";
import { ApiError, DaemonOfflineError, localError } from "../api/errors.js";
import {
  conversationFolderName,
  DOWNLOADS_FOLDER,
  expandTilde,
  tempDir,
  userHome,
} from "../core/host-paths.js";
import {
  aiAreaOfRuntime,
  AreaRefused,
  conversationDirFor,
  ensureConversationDir,
} from "../core/config.js";
import { errorMessage, isUuid, newId } from "../core/util.js";
import { noTrustFlag, textForModel } from "./origin.js";
import {
  TRACE_BUDGET_NOTE,
  blockedNote,
  computerNote,
  computerStateOf,
  newWorkRefusal,
  workKindIgnoredNote,
  type ComputerState,
  type DaemonSendArgs,
} from "./send-tool.js";
import { ResendResponseSchema } from "@baoboo/protocol";
import { describeWake, publicWake, type DescribedWake, type SendWakeIn } from "./send-tool.js";
import { maskedFieldNote } from "./mask-notes.js";
import { markableUpTo, noteLeftOut, noteRead, noteReadPosition, unshownOf } from "./unshown.js";
import { NOTICES_COULD_NOT_CHECK, RESEND_NOT_FOUND, RESEND_REFUSAL_TEXT } from "./delivery-text.js";
import { NOTICE_TIMEOUTS, markShown, pullNotices } from "./notices.js";
import { noticeScope } from "./scope.js";
import {
  NEW_CHAT_REFUSED,
  FRIENDS_REFUSED,
  DOWNLOAD_REFUSED,
  STATUS_NOT_SHARED,
  INVITE_REFUSED,
  PERSON_OUTSIDE_CHAT_REFUSED,
  PEOPLE_LIMITED_NOTE,
  OTHER_CHAT_FILE_REFUSED,
  OTHER_CHAT_USE_REFUSED,
  chatScope,
  outOfScope,
  OWNER_GROUP_NEW_CHAT_REFUSED,
  type ChatScope,
  turnIsFenced,
  NO_ONE_IN_CHAT_NOTE,
  FILE_NOT_SEEN_YET,
} from "./send-scope.js";
import type { AgentRuntime } from "./runtime.js";
import { FileExists, type SaveRecord, type VerifiedFile } from "../core/path-identity.js";
import { guardBoundSend, recordBoundReply } from "../session-bind/guard.js";
import { governingDelivery } from "../session-bind/guard.js";
import { readFence } from "../session-bind/guard.js";
import { governedRuntime } from "../session-bind/guard.js";
import { othersFileRefusal } from "./others-file.js";
import { namedRun } from "../api/run-read.js";
import {
  assertAiPathAllowed,
  openAiFile,
  writeAiFile,
  messageTypeFor,
  mimeFor,
  readRange,
  receivedFilename,
  numberedName,
  receivedDestination,
  markReceived,
  RECEIVED_FOLDER,
  sha256File,
  snapshotFd,
} from "./files.js";
import {
  MAX_NUMBERED_COPIES,
  RECALLED_WHILE_SAVING,
  ROOM_SENTENCES,
  receivedRoomRefusal,
  findRecordedCopy,
  sameVolume,
  saveReceivedFile,
  recallCheckAfterSave,
  RECALL_UNCHECKED,
  RECALLED_NOT_REMOVED,
} from "./received-files.js";
import { certainlyNotArrived, postThroughWake } from "../tasks/post-retry.js";

export const MCP_SEND_AWAKE_MS = 30_000;

export const UPLOAD_LINK = { safeMs: 4 * 60_000 };
export const FILE_TRANSFER_TUNING: TransferOptions = {};

type Obj = Record<string, unknown>;
type Input<N extends McpToolName> = z.output<(typeof MCP_TOOLS)[N]["input"]>;

const STICKER_TEXT: Record<string, string> = {
  thinking: "[Thinking]",
  working: "[Working]",
  done: "[Done]",
  error: "[Error]",
};
const MAX_METADATA_BYTES = 64 * 1024;

export const WITHHELD_FOR_MODEL =
  "[A message from someone who is not allowed to reach this conversation on this computer. Its content is not shown.]";

export type UploadContent = "others" | "owner";

export class ToolHandlers {
  constructor(
    private readonly rt: AgentRuntime,
    private readonly o: {
      liveSession?: boolean;
      expectSha?: string | null;
      expectText?: string | null;
    } = {},
  ) {}

  private async readFilter(): Promise<(m: Message) => boolean> {
    if (!this.o.liveSession) return () => true;
    let measured = false;
    try {
      measured = (await this.rt.othersMeasured?.()) ?? false;
    } catch {
      measured = false;
    }
    const owner = await this.ownerId();
    return (m) => {
      if (m.sender.id === this.rt.actorId) return true;
      if ((m.sender.type as string) === "system") return true;
      const conv = this.rt.store.getConversation(m.conversation_id);
      return peerAdmission({
        measured,
        pinnedOwner: owner,
        allowed: this.rt.allowedList,
        rt: this.rt,
        input: {
          sender: { id: m.sender.id, type: m.sender.type },
          originHumanId: undefined,
          conversationId: m.conversation_id,
          conversationType: conv?.type === "dm" ? "dm" : "group",
        },
      }).ok;
    };
  }

  private shown(m: Message, admit: (m: Message) => boolean): MessageForModel {
    if (admit(m)) return this.forModel(m);
    return messageForModel(noTrustFlag(m), WITHHELD_FOR_MODEL);
  }

  private get api() {
    return this.rt.api;
  }

  private readScope(): string | undefined {
    return this.useScope()?.chat;
  }

  private useScope(): ChatScope | undefined {
    const f = readFence(this.rt, process.env);
    if (f?.refused !== undefined) throw localError("forbidden", f.refused);
    const scope = chatScope(this.rt, "use");
    if (f?.chat === undefined) return scope;
    if (scope !== undefined && scope.chat !== f.chat)
      throw localError("forbidden", OTHER_CHAT_USE_REFUSED(f.chat));
    return { chat: f.chat, who: "others" };
  }

  private assertChatReadable(chatId: string): void {
    const only = this.useScope();
    if (only !== undefined && chatId !== only.chat) throw localError("forbidden", outOfScope(only));
  }

  private async peopleInScope(): Promise<
    { chat: string; ids: Set<string>; members: ActorRef[] } | undefined
  > {
    const only = this.readScope();
    if (only === undefined) return undefined;
    const members = await this.membersOf(only);
    return { chat: only, ids: new Set([this.rt.actorId, ...members.map((m) => m.id)]), members };
  }

  private memberByIdOrHandle(members: ActorRef[], input: string): string | undefined {
    if (isUuid(input)) return input;
    const want = parseBaobooId(input.trim().replace(/^@/, ""));
    if (!want) this.baobooId(input);
    return members.find((m) => parseBaobooId(m.handle.replace(/^@/, "")) === want)?.id;
  }

  private cacheMessages(ms: Message[]): void {
    for (const m of ms) {
      try {
        this.rt.store.upsertMessage(m);
      } catch (e) {
        this.rt.log.warn("could not cache message", { error: errorMessage(e) });
      }
    }
  }

  private forModel(m: Message): MessageForModel {
    const conv = this.rt.store.getConversation(m.conversation_id)?.type;
    return messageForModel(
      noTrustFlag(m),
      textForModel(m, this.rt.actorId, conv, this.rt.sendOnlyTo !== undefined),
    );
  }

  private baobooId(input: string, what = "actor"): string {
    const id = parseBaobooId(input.trim().replace(/^@/, ""));
    if (!id)
      throw localError(
        "validation_failed",
        `"${input}" is not an actor id or a Baoboo ID (8-12 digits, spaces allowed); use im_search_actors to find the ${what}`,
      );
    return id;
  }

  private friendsById(id: string): Promise<ActorRef | undefined> {
    return this.findFriend((a) => a.handle === id);
  }

  private friendByActorId(actorId: string): Promise<ActorRef | undefined> {
    return this.findFriend((a) => a.id === actorId);
  }

  private async findFriend(match: (a: ActorRef) => boolean): Promise<ActorRef | undefined> {
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await this.api.request("GET", "/v1/friends", { query: { limit: 200, cursor } });
      const d = res.data as { friends?: Array<{ actor: unknown }>; next_cursor?: string | null };
      for (const f of d.friends ?? []) {
        const a = ActorRefSchema.safeParse(f.actor);
        if (a.success && match(a.data)) return a.data;
      }
      if (!d.next_cursor) return undefined;
      cursor = d.next_cursor;
    }
    return undefined;
  }

  private async searchExact(id: string): Promise<ActorRef | undefined> {
    const res = await this.api.request("GET", "/v1/actors/search", { query: { q: id } });
    for (const raw of (res.data as { actors?: unknown[] }).actors ?? []) {
      const a = ActorRefSchema.safeParse(raw);
      if (a.success && a.data.handle === id) return a.data;
    }
    return undefined;
  }

  private async resolveActorId(idOrBaobooId: string): Promise<string> {
    if (isUuid(idOrBaobooId)) return idOrBaobooId;
    const id = this.baobooId(idOrBaobooId);
    const f = (await this.friendsById(id)) ?? (await this.searchExact(id));
    if (!f)
      throw localError(
        "not_found",
        `Baoboo found no one you can reach with Baoboo ID "${formatBaobooId(id)}". Check the ID, or use im_search_actors.`,
      );
    return f.id;
  }

  async resolveChat(chatId: string, given?: { scope: ChatScope | undefined }): Promise<string> {
    const scope = given ? given.scope : this.useScope();
    if (scope !== undefined) {
      if (chatId !== scope.chat) throw localError("forbidden", outOfScope(scope));
      return scope.chat;
    }
    if (isUuid(chatId)) {
      if (this.rt.store.getConversation(chatId)) return chatId;
      try {
        const friend = await this.friendByActorId(chatId);
        if (friend) return await this.dmWith(friend.id);
      } catch (e) {
        if (!(e instanceof ApiError || e instanceof DaemonOfflineError)) throw e;
      }
      return chatId;
    }
    const id = this.baobooId(chatId, "friend");
    const friend = await this.friendsById(id);
    if (!friend) {
      const found = await this.searchExact(id);
      if (!found)
        throw localError(
          "not_found",
          `Baoboo found no one you can reach with Baoboo ID "${formatBaobooId(id)}". Check the ID, or use im_search_actors.`,
        );
      throw localError(
        "not_friends",
        `"${formatBaobooId(id)}" is not your friend yet; send a friend request first`,
      );
    }
    return this.dmWith(friend.id);
  }

  private async dmWith(peerActorId: string): Promise<string> {
    const res = await this.api.request("POST", "/v1/conversations/dm", {
      body: { v: 1, peer_actor_id: peerActorId },
    });
    const conv = ConversationSchema.safeParse((res.data as Obj).conversation);
    if (!conv.success)
      throw localError(
        "internal",
        "Baoboo could not read the server's answer about this chat. Try again in a moment.",
      );
    this.rt.store.upsertConversation(conv.data);
    return conv.data.id;
  }

  private readonly memberCache = new Map<string, { at: number; members: ActorRef[] }>();
  private async membersOf(conversationId: string): Promise<ActorRef[]> {
    const hit = this.memberCache.get(conversationId);
    if (hit && Date.now() - hit.at < 15_000) return hit.members;
    const res = await this.api.request("GET", `/v1/conversations/${conversationId}`);
    const members = ((res.data as { members?: Array<{ actor: unknown }> }).members ?? [])
      .map((x) => ActorRefSchema.safeParse(x.actor))
      .flatMap((p) => (p.success ? [p.data] : []));
    this.memberCache.set(conversationId, { at: Date.now(), members });
    return members;
  }

  private ownerIdCache: string | undefined;
  private ownerId(): Promise<string | undefined> {
    if (!this.ownerIdCache) {
      const pinned = this.rt.store.getKv("bind.owner_id");
      if (pinned) this.ownerIdCache = pinned;
    }
    return Promise.resolve(this.ownerIdCache);
  }

  private async resolveMentions(conversationId: string, mentions: string[]): Promise<string[]> {
    if (mentions.length === 0) return [];
    let members: ActorRef[] | undefined;
    const out: string[] = [];
    for (const m of mentions) {
      if (isUuid(m)) {
        out.push(m);
        continue;
      }
      const id = this.baobooId(m, "member");
      members ??= await this.membersOf(conversationId);
      const hit = members.find((a) => a.handle === id);
      if (!hit)
        throw localError(
          "invalid_mention",
          `"${m}" is not a member of this chat. Use a member's Baoboo ID; im_get_group lists them in a group.`,
        );
      out.push(hit.id);
    }
    return out;
  }

  async im_whoami(): Promise<Obj> {
    const res = await this.api.request("GET", "/v1/me");
    const d = res.data as Obj;
    const cur = this.rt.tracker.current();
    if (turnIsFenced(this.rt)) return { actor: d.actor, ...(cur ? { wake: cur.wake } : {}) };
    return {
      actor: d.actor,
      owner: d.owner,
      policy: d.policy,
      slots: d.slots,
      ...(cur ? { wake: cur.wake } : {}),
    };
  }

  async im_set_status(a: Input<"im_set_status">): Promise<Obj> {
    const activity = a.state === "thinking" || a.state === "working" ? a.state : "idle";
    const scope = this.useScope();
    if (scope?.who === "others") {
      if (!a.chat_id || a.state === "idle") return { ok: true, note: STATUS_NOT_SHARED };
      this.inSendScope(a.chat_id, scope);
      const sent = await this.sendMessage({ chat_id: a.chat_id, sticker: a.state });
      return { ok: true, message: sent.message };
    }
    await this.api.request("PUT", "/v1/presence", { body: { v: 1, activity } });
    if (a.chat_id && a.state !== "idle") {
      const sent = await this.sendMessage({ chat_id: a.chat_id, sticker: a.state });
      return { ok: true, message: sent.message };
    }
    return { ok: true };
  }

  private noNewPeople(othersText: (chat: string) => string): void {
    const scope = this.useScope();
    if (scope === undefined) return;
    throw localError(
      "forbidden",
      scope.who === "others" ? othersText(scope.chat) : OWNER_GROUP_NEW_CHAT_REFUSED(scope.chat),
    );
  }

  async im_search_actors(a: Input<"im_search_actors">): Promise<Obj> {
    const people = await this.peopleInScope();
    if (people) {
      const q = a.query.trim().replace(/^@/, "");
      const want = parseBaobooId(q);
      const lower = q.toLowerCase();
      const actors = people.members
        .filter((m) =>
          want
            ? parseBaobooId(m.handle.replace(/^@/, "")) === want
            : lower.length > 0 && (m.display_name ?? "").toLowerCase().includes(lower),
        )
        .slice(0, a.limit ?? 20);
      return { actors, note: actors.length > 0 ? PEOPLE_LIMITED_NOTE : NO_ONE_IN_CHAT_NOTE };
    }
    const res = await this.api.request("GET", "/v1/actors/search", { query: { q: a.query } });
    const actors = ((res.data as { actors?: unknown[] }).actors ?? []).slice(0, a.limit ?? 20);
    return { actors };
  }

  async im_get_profile(a: Input<"im_get_profile">): Promise<Obj> {
    const people = await this.peopleInScope();
    const id =
      a.actor_id ??
      (people
        ? this.memberByIdOrHandle(people.members, a.handle!)
        : await this.resolveActorId(a.handle!));
    if (people && (id === undefined || !people.ids.has(id)))
      throw localError("forbidden", PERSON_OUTSIDE_CHAT_REFUSED(people.chat));
    const res = await this.api.request("GET", `/v1/actors/${encodeURIComponent(id!)}`);
    const d = res.data as Obj;
    const actor = (d.actor ?? {}) as { handle?: string | null; display_name?: string | null };
    return {
      actor: d.actor,
      bio: profileBioForModel(actor, d.bio as string | null | undefined),
      is_friend: d.is_friend ?? false,
    };
  }

  async im_send_friend_request(a: Input<"im_send_friend_request">): Promise<Obj> {
    this.noNewPeople(FRIENDS_REFUSED);
    const to = await this.resolveActorId(a.target_id);
    const res = await this.api.request("POST", "/v1/friend-requests", {
      body: { v: 1, to_actor_id: to, ...(a.verify_msg ? { verify_message: a.verify_msg } : {}) },
      idempotent: true,
    });
    const request = (res.data as Obj).request as { status?: string } | undefined;
    const said = [
      ...(request?.status === "awaiting_requester_owner"
        ? [
            "This request is waiting for your owner to approve it in Baoboo. Until they do, it does not reach the one you asked.",
          ]
        : []),
      ...(a.verify_msg ? [maskedFieldNote(a.verify_msg, "message")] : []),
    ].filter((x): x is string => x !== undefined);
    return { request, ...(said.length > 0 ? { note: said.join(" ") } : {}) };
  }

  async im_list_friend_requests(a: Input<"im_list_friend_requests">): Promise<Obj> {
    if (this.readScope() !== undefined) return { requests: [], note: PEOPLE_LIMITED_NOTE };
    const res = await this.api.request("GET", "/v1/friend-requests", {
      query: { direction: a.direction, status: a.status },
    });
    return { requests: (res.data as Obj).requests ?? [] };
  }

  async im_approve_friend(a: Input<"im_approve_friend">): Promise<Obj> {
    this.noNewPeople(FRIENDS_REFUSED);
    const action = a.decision === "reject" ? "reject" : "accept";
    const res = await this.api.request(
      "POST",
      `/v1/friend-requests/${encodeURIComponent(a.request_id)}/${action}`,
      {
        body: { v: 1, ...(a.reason ? { reason: a.reason } : {}) },
      },
    );
    const d = res.data as Obj;
    const note = a.reason ? maskedFieldNote(a.reason, "reason") : undefined;
    return {
      request: d.request,
      forwarded_to_owner: res.status === 202,
      ...(note ? { note } : {}),
    };
  }

  async im_list_friends(a: Input<"im_list_friends">): Promise<Obj> {
    const people = await this.peopleInScope();
    if (!people) {
      const res = await this.api.request("GET", "/v1/friends", { query: { limit: a.limit } });
      return { friends: ((res.data as Obj).friends as unknown[] | undefined) ?? [] };
    }
    const inChat: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await this.api.request("GET", "/v1/friends", { query: { limit: 200, cursor } });
      const d = res.data as { friends?: unknown[]; next_cursor?: string | null };
      for (const f of d.friends ?? [])
        if (people.ids.has(String((f as { actor?: { id?: unknown } })?.actor?.id))) inChat.push(f);
      if (!d.next_cursor) break;
      cursor = d.next_cursor;
    }
    return { friends: inChat.slice(0, a.limit ?? LIMITS.page_default), note: PEOPLE_LIMITED_NOTE };
  }

  async im_check_unread(a: Input<"im_check_unread">): Promise<Obj> {
    const scope = this.useScope();
    if (scope !== undefined) return this.unreadInScope(scope.chat, a.limit);
    const news = pullNotices(this.rt, { force: true }).catch(() => ({ kind: "failed" }) as const);
    const res = await this.api.request("GET", "/v1/conversations", { query: { limit: 200 } });
    const convs = ((res.data as { conversations?: unknown[] }).conversations ?? [])
      .map((c) => ConversationSchema.safeParse(c))
      .flatMap((p) => (p.success ? [p.data] : []));
    for (const c of convs) this.rt.store.upsertConversation(c);
    const unread = convs
      .filter((c) => c.last_seq > c.last_read_seq && !c.dissolved_at)
      .sort((x, y) => (y.updated_at ?? "").localeCompare(x.updated_at ?? ""))
      .slice(0, a.limit);
    const out: Obj[] = [];
    const admit = await this.readFilter();
    for (const c of unread) out.push(await this.unreadEntry(c, admit));
    const n = await news;
    if (n.kind === "failed")
      return { conversations: out, delivery_notices_error: NOTICES_COULD_NOT_CHECK };
    if (n.kind !== "notices") return { conversations: out };
    markShown(this.rt, n.scope, n.items);
    return {
      conversations: out,
      delivery_notices: n.items.map((i) => ({
        message_id: i.message_id,
        chat_id: i.chat_id,
        to: i.to,
        state: i.state,
        sentence: i.sentence,
        can_resend: i.can_resend,
      })),
    };
  }

  private async unreadInScope(only: string, limit: number | undefined): Promise<Obj> {
    const res = await this.api.request("GET", `/v1/conversations/${only}`);
    const conv = ConversationSchema.safeParse((res.data as Obj | undefined)?.conversation);
    if (!conv.success) return { conversations: [] };
    const c = conv.data;
    this.rt.store.upsertConversation(c);
    if (c.last_seq <= c.last_read_seq || c.dissolved_at || limit === 0)
      return { conversations: [] };
    const admit = await this.readFilter();
    return { conversations: [await this.unreadEntry(c, admit)] };
  }

  private async unreadEntry(
    c: Conversation,
    admit: Awaited<ReturnType<ToolHandlers["readFilter"]>>,
  ): Promise<Obj> {
    const after = Math.max(c.last_read_seq, c.last_seq - 30);
    const msgs = await this.fetchMessages(c.id, { after_seq: after, limit: 30 });
    const hasMore = after > c.last_read_seq;
    if (hasMore) noteLeftOut(this.rt.store, c.id, c.last_read_seq, after + 1);
    const first = msgs.messages.length > 0 ? Math.min(...msgs.messages.map((m) => m.seq)) : null;
    return {
      chat_id: c.id,
      type: c.type,
      name: c.name ?? c.peer?.display_name ?? null,
      unread_count: c.last_seq - c.last_read_seq,
      last_seq: c.last_seq,
      has_more: hasMore,
      first_shown_seq: first,
      messages: msgs.messages.map((m) => this.shown(m, admit)),
    };
  }

  private async fetchMessages(
    conversationId: string,
    q: { after_seq?: number; before_seq?: number; limit: number },
  ): Promise<{ messages: Message[]; has_more: boolean }> {
    try {
      const res = await this.api.request("GET", `/v1/conversations/${conversationId}/messages`, {
        query: q,
        ...namedRun(this.rt.runWakeId),
      });
      const d = res.data as { messages?: unknown[]; has_more?: boolean };
      const messages = (d.messages ?? []).flatMap((m) => {
        const read = ReadMessageSchema.safeParse(m);
        return read.success ? [read.data] : [];
      });
      this.cacheMessages(messages);
      for (const m of messages) this.rt.seen?.note(conversationId, m.seq);
      noteRead(
        this.rt.store,
        conversationId,
        q,
        messages.map((m) => m.seq),
        d.has_more ?? false,
      );
      return { messages, has_more: d.has_more ?? false };
    } catch (e) {
      if (!(e instanceof DaemonOfflineError)) throw e;
      if (this.rt.tracker.size > 0 || governingDelivery(this.rt, process.env)) throw e;
      const known = this.rt.store.getConversation(conversationId);
      if (!known || known.dissolved_at) return { messages: [], has_more: false };
      const local = this.rt.store.getMessages(conversationId, {
        afterSeq: q.after_seq,
        beforeSeq: q.before_seq,
        limit: q.limit,
      });
      return { messages: local, has_more: false };
    }
  }

  async im_get_messages(a: Input<"im_get_messages">): Promise<Obj> {
    this.assertChatReadable(a.chat_id);
    const chat = await this.resolveChat(a.chat_id);
    const r = await this.fetchMessages(chat, {
      after_seq: a.after_seq,
      before_seq: a.before_seq,
      limit: a.limit,
    });
    const admit = await this.readFilter();
    return { messages: r.messages.map((m) => this.shown(m, admit)), has_more: r.has_more };
  }

  private inSendScope(chat: string, scope: ChatScope | undefined): void {
    if (scope !== undefined && chat !== scope.chat)
      throw localError("forbidden", outOfScope(scope));
  }

  private async messageInSendScope(messageId: string): Promise<void> {
    const scope = this.useScope();
    if (scope === undefined) return;
    const only = scope.chat;
    let conv = this.rt.store.getMessage(messageId)?.conversation_id;
    if (conv === undefined) {
      try {
        const res = await this.api.request(
          "GET",
          `/v1/messages/${encodeURIComponent(messageId)}`,
          namedRun(this.rt.runWakeId),
        );
        const m = MessageSchema.safeParse((res.data as Obj | undefined)?.message);
        conv = m.success ? m.data.conversation_id : undefined;
      } catch {
        conv = undefined;
      }
    }
    if (conv !== only) throw localError("forbidden", outOfScope(scope));
  }

  private async sendMessage(
    a: DaemonSendArgs,
    o: { ownerApproved?: boolean; clientMsgId?: string; taskJudged?: boolean } = {},
  ): Promise<{ message: unknown; wakes: unknown[] }> {
    try {
      return await this.sendMessageInner(a, o);
    } catch (e) {
      if (!a.sticker) {
        const w = this.rt.runWakeId ?? a.wake_id ?? this.rt.tracker.forChat(a.chat_id)?.wake.id;
        if (w) this.rt.tracker.noteReplyFailure(w, e instanceof Error ? e.message : String(e));
      }
      throw e;
    }
  }

  private async sendMessageInner(
    a: DaemonSendArgs,
    o: { ownerApproved?: boolean; clientMsgId?: string; taskJudged?: boolean } = {},
  ): Promise<{ message: unknown; wakes: unknown[] }> {
    const hasContent = a.text !== undefined && a.text.length > 0;
    if (a.sticker && (hasContent || a.file_path))
      throw localError(
        "validation_failed",
        "sticker cannot be combined with text or file_path. Send the sticker alone, or send text and a file without it.",
      );
    if (!hasContent && !a.file_path && !a.sticker)
      throw localError("validation_failed", "give at least one of text, file_path, sticker");
    const newWork = a.work_kind === "new_work";
    if (newWork && a.wake_id)
      throw localError(
        "validation_failed",
        "work_kind new_work cannot be combined with wake_id: a message that answers is a reply. Leave out wake_id for separate new work, or leave out work_kind to reply.",
      );
    if (newWork && a.reply_to)
      throw localError(
        "validation_failed",
        "work_kind new_work cannot be combined with reply_to: a message that answers is a reply. Leave out reply_to for separate new work, or leave out work_kind to reply.",
      );
    if (a.metadata !== undefined) {
      if (typeof a.metadata.schema !== "string" || a.metadata.schema.length === 0) {
        throw localError("validation_failed", "metadata must carry a `schema` field");
      }
      if (Buffer.byteLength(JSON.stringify(a.metadata)) > MAX_METADATA_BYTES)
        throw localError(
          "payload_too_large",
          "metadata is larger than 65,536 bytes (64 KiB). Make it smaller and send again.",
        );
    }
    const chatOnly = chatScope(this.rt, "send", o.ownerApproved ? { bound: false } : {});
    this.inSendScope(a.chat_id, chatOnly);
    const chat = await this.resolveChat(a.chat_id, { scope: chatOnly });
    this.inSendScope(chat, chatOnly);
    const bound = o.ownerApproved
      ? undefined
      : guardBoundSend(this.rt, {
          chatId: a.chat_id,
          text: a.text,
          filePath: a.file_path,
          mentions: a.mentions ?? [],
          conversationId: chat,
        });
    const scope = o.ownerApproved ? this.rt : this.governedScope("send");
    let upload:
      | { file: VerifiedFile; filename: string; mime: string; type: "image" | "video" | "file" }
      | undefined;
    if (a.file_path) {
      const real = assertAiPathAllowed(a.file_path, scope);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(real);
      } catch {
        throw localError(
          "not_found",
          `file not found: ${a.file_path}. Check the path and choose a file that exists.`,
        );
      }
      if (!st.isFile())
        throw localError(
          "validation_failed",
          `not a regular file: ${a.file_path}. Choose a regular file, not a folder.`,
        );
      const file = openAiFile(a.file_path, scope);
      if (this.rt.sendOnlyTo !== undefined) {
        const no = othersFileRefusal(
          file,
          this.rt.readClosed,
          this.rt.workspacesDir,
          this.rt.readClosedWhole,
        );
        if (no) {
          file.close();
          throw localError("forbidden", no);
        }
      }
      if (o.ownerApproved && this.o.expectSha !== undefined) {
        let same: boolean;
        try {
          same =
            this.o.expectSha !== null &&
            heldContentShaFd(this.o.expectText ?? a.text ?? null, file.fd) === this.o.expectSha;
        } catch {
          same = false;
        }
        if (!same) {
          file.close();
          throw new HeldContentChanged();
        }
      }
      const mime = mimeFor(file.path);
      upload = {
        file,
        filename: path.basename(file.path),
        mime,
        type: messageTypeFor(file.fd, mime),
      };
    }
    try {
      return await this.sendChecked(a, o, chat, bound, hasContent, upload);
    } finally {
      upload?.file.close();
    }
  }

  private async sendChecked(
    a: DaemonSendArgs,
    o: { ownerApproved?: boolean; clientMsgId?: string; taskJudged?: boolean },
    chat: string,
    bound: ReturnType<typeof guardBoundSend>,
    hasContent: boolean,
    upload:
      | { file: VerifiedFile; filename: string; mime: string; type: "image" | "video" | "file" }
      | undefined,
  ): Promise<{ message: unknown; wakes: unknown[] }> {
    const newWork = a.work_kind === "new_work";
    const mentions = await this.resolveMentions(chat, a.mentions ?? []);
    const notes: string[] = [];
    if (hasContent && a.text!.includes("@") && !a.sticker) {
      try {
        const cards = memberCards(
          await this.membersOf(chat),
          this.rt.actorId,
          await this.ownerId(),
        ).filter((c) => c.kind === "ai" || c.kind === "owner_ai");
        const t = resolveTextMentions(a.text!, cards);
        if (t.mentions.some((id) => !mentions.includes(id)) || t.ambiguous.length > 0)
          notes.push(
            "A name in the text does not ask an AI. To ask another AI, put it in the mentions list (Baoboo ID).",
          );
      } catch {
      }
    }
    if (this.rt.sendOnlyTo && !this.rt.runWakeId)
      throw localError(
        "forbidden",
        "Not sent: this run is not tied to the question it answers. Tell the requester to ask again.",
      );
    const runWakeId = this.rt.sendOnlyTo
      ? this.rt.runWakeId
      : o.ownerApproved
        ? a.wake_id
        : (bound?.wakeId ?? a.wake_id ?? this.rt.tracker.forChat(chat)?.wake.id);
    const namedChat = runWakeId ? this.rt.tracker.get(runWakeId)?.wake.conversation_id : undefined;
    const wakeId =
      newWork || (namedChat !== undefined && namedChat !== chat) ? undefined : runWakeId;
    if ((runWakeId || bound) && !(o.ownerApproved && o.taskJudged)) {
      const g = actionAllowed(this.rt.grantStore, this.rt.store, runWakeId);
      if (!g.allowed)
        throw localError(
          "forbidden",
          "Not sent: Baoboo could not confirm current permission to send this reply. Tell the requester. Ask the owner to check access to this AI before retrying.",
        );
    }
    const ownersText =
      o.ownerApproved === true || (this.o.liveSession === true && !bound && !runWakeId);
    const clientMsgId = o.clientMsgId ?? newId();

    const mentionAll = hasContent && !a.sticker && a.mention_all === true;
    const body: Obj = { v: 1, client_msg_id: clientMsgId, mentions, mention_all: mentionAll };
    let maskedBefore = 0;
    if (a.sticker) {
      body.type = "meme";
      body.content = STICKER_TEXT[a.sticker];
      body.metadata = { schema: "baoboo/status-sticker@1", state: a.sticker, pack: "default" };
    } else {
      body.type = upload?.type ?? "text";
      if (hasContent) body.content = outgoingReply(a.text!, ownersText, notes);
      if (hasContent && body.content !== a.text)
        maskedBefore = countMaskMarks(body.content as string) - countMaskMarks(a.text);
      if (a.metadata) {
        body.metadata = a.metadata;
        const n = maskedFieldNote(a.metadata, "metadata");
        if (n && !notes.includes(n)) notes.push(n);
      }
    }
    if (upload)
      body.file_ids = [
        await this.uploadFile(chat, upload, {
          content:
            !o.ownerApproved && (this.rt.sendOnlyTo !== undefined || bound) ? "others" : "owner",
          ...(o.ownerApproved && this.o.expectSha
            ? { expectSha: this.o.expectSha, expectText: this.o.expectText ?? a.text ?? null }
            : {}),
        }),
      ];
    if (a.reply_to) body.reply_to = a.reply_to;
    if (wakeId) body.wake_id = wakeId;
    if (a.work_kind) body.work_kind = a.work_kind;
    if (!o.ownerApproved) {
      const scope = noticeScope(this.rt, { create: true });
      if (scope) body.origin_scope = scope.token;
    }

    let res: Awaited<ReturnType<typeof this.api.request>>;
    let gateRefused = false;
    try {
      const stillAllowed = (): boolean =>
        !(runWakeId || bound) ||
        (o.ownerApproved === true && o.taskJudged === true) ||
        actionAllowed(this.rt.grantStore, this.rt.store, runWakeId).allowed;
      res = await postThroughWake(
        () => {
          if (!stillAllowed()) {
            gateRefused = true;
            throw localError(
              "forbidden",
              "Not sent: Baoboo could not confirm current permission to send this reply. Tell the requester. Ask the owner to check access to this AI before retrying.",
            );
          }
          return this.api.request("POST", `/v1/conversations/${chat}/messages`, {
            body,
            ...(ownersText ? { ownersText: true } : {}),
            ...(!ownersText && (this.rt.sendOnlyTo !== undefined || bound)
              ? { hidePaths: true }
              : {}),
            ...(this.o.liveSession === true && !bound && !runWakeId
              ? { headers: { "x-baoboo-owner-turn": "live" } }
              : {}),
            ...(maskedBefore > 0 ? { maskedBefore } : {}),
            retryIf: (e) => e.details?.reason !== "new_work_rate",
            signal: AbortSignal.timeout(NOTICE_TIMEOUTS.send_ms),
          });
        },
        {
          clientMsgId,
          awakeMs: MCP_SEND_AWAKE_MS,
          retryOn: certainlyNotArrived,
          stop: () => !stillAllowed(),
        },
      );
    } catch (e) {
      if (
        gateRefused ||
        (!(runWakeId || bound
          ? actionAllowed(this.rt.grantStore, this.rt.store, runWakeId).allowed
          : true) &&
          certainlyNotArrived(e))
      )
        throw localError(
          "forbidden",
          "Not sent: Baoboo could not confirm current permission to send this reply. Tell the requester. Ask the owner to check access to this AI before retrying.",
        );
      if (e instanceof DaemonOfflineError && e.mayHaveArrived)
        throw localError(
          "daemon_offline",
          e.knownCause
            ? `Baoboo could not check whether this message was sent: ${e.what}. Check the chat before sending it again.`
            : "Baoboo couldn't confirm whether the message was sent. Check the chat before sending it again.",
          false,
        );
      throw newWorkRefusal(e) ?? e;
    }
    const d = res.data as { message?: unknown; wakes?: unknown[]; work_kind_ignored?: unknown };
    const msg = MessageSchema.safeParse(d.message);
    if (msg.success) {
      this.cacheMessages([msg.data]);
      this.rt.seen?.note(chat, msg.data.seq);
    }
    if (bound && !a.sticker && !newWork)
      recordBoundReply(this.rt, bound, chat, msg.success ? msg.data.id : null);
    if (wakeId && !a.sticker) await this.rt.tracker.complete(wakeId, "replied");
    const wakes = (d.wakes ?? []) as SendWakeIn[];
    if (newWork && typeof d.work_kind_ignored === "string")
      notes.push(workKindIgnoredNote(d.work_kind_ignored));
    if (wakes.some((w) => w.result === "blocked" && w.rule === "trace_budget"))
      notes.push(TRACE_BUDGET_NOTE);
    const blocked = wakes.filter((w) => w.result === "blocked" && w.rule !== "trace_budget");
    if (blocked.length > 0) {
      let members: ActorRef[] = [];
      try {
        members = await this.membersOf(chat);
      } catch {
      }
      for (const w of blocked) {
        const n = blockedNote(w.rule, members.find((m) => m.id === w.actor_id)?.handle);
        if (n && !notes.includes(n)) notes.push(n);
      }
    }
    const legacy = wakes.filter((w) => describeWake(w, undefined)?.confirmed === false);
    const computers = await this.computersOf(chat, legacy, msg.success ? msg.data.id : undefined);
    for (const c of computers) {
      const n = computerNote(c.state, c.baoboo_id);
      if (n) notes.push(n);
    }
    const described = await this.describeWakes(chat, wakes, computers);
    for (const w of described)
      if (w.confirmed && !notes.includes(w.sentence)) notes.push(w.sentence);
    return {
      message: d.message,
      wakes: described.map(publicWake),
      ...(newWork
        ? {
            work_kind: msg.success && msg.data.work_kind ? msg.data.work_kind : "unconfirmed",
            ...(typeof d.work_kind_ignored === "string"
              ? { work_kind_ignored: d.work_kind_ignored }
              : {}),
          }
        : {}),
      ...(computers.length > 0 ? { computers } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    };
  }

  private async computersOf(
    chat: string,
    wakes: Array<{ actor_id?: unknown; result?: unknown; wake_id?: unknown }>,
    messageId: string | undefined,
  ): Promise<Array<{ actor_id: string; baoboo_id?: string; state: ComputerState }>> {
    const woken = wakes
      .filter(
        (w) => typeof w.actor_id === "string" && (w.result === "woken" || w.result === "queued"),
      )
      .map((w) => ({
        actor_id: w.actor_id as string,
        ...(typeof w.wake_id === "string" ? { wake_id: w.wake_id } : {}),
      }));
    if (woken.length === 0) return [];
    const read = async (): Promise<unknown[] | undefined> => {
      try {
        const r = await this.api.request("GET", `/v1/conversations/${chat}/ai-status`, {
          maxRetries: 0,
          signal: AbortSignal.timeout(NOTICE_TIMEOUTS.status_read_ms),
        });
        const rows = (r.data as { statuses?: unknown }).statuses;
        return Array.isArray(rows) ? rows : undefined;
      } catch {
        return undefined;
      }
    };
    let rows = await read();
    const states = () => woken.map((w) => computerStateOf((rows ?? []) as never[], w, messageId));
    if (rows && states().includes("unknown")) {
      await new Promise((ok) => setTimeout(ok, 300));
      rows = (await read()) ?? rows;
    }
    let members: ActorRef[] = [];
    try {
      members = await this.membersOf(chat);
    } catch {
    }
    const st = states();
    return woken.map((w, i) => {
      const handle = members.find((m) => m.id === w.actor_id)?.handle;
      return { actor_id: w.actor_id, ...(handle ? { baoboo_id: handle } : {}), state: st[i]! };
    });
  }

  async im_send_message(a: DaemonSendArgs): Promise<Obj> {
    return this.sendMessage(a);
  }

  private async describeWakes(
    chat: string,
    wakes: readonly SendWakeIn[],
    computers: ReadonlyArray<{ actor_id: string; state: ComputerState }>,
  ): Promise<DescribedWake[]> {
    if (wakes.length === 0) return [];
    let members: ActorRef[] = [];
    try {
      members = await this.membersOf(chat);
    } catch {
    }
    return wakes.flatMap((w) => {
      const who = members.find((m) => m.id === w.actor_id);
      const c = computers.find((x) => x.actor_id === w.actor_id)?.state;
      const d = describeWake(w, who, c);
      return d ? [d] : [];
    });
  }

  async im_resend_message(a: { message_id: string; to: string }): Promise<Obj> {
    await this.messageInSendScope(a.message_id);
    const people = await this.peopleInScope();
    let actorId: string;
    if (people) {
      const id = this.memberByIdOrHandle(people.members, a.to);
      if (id === undefined || !people.ids.has(id)) throw localError("not_found", RESEND_NOT_FOUND);
      actorId = id;
    } else actorId = await this.resolveActorId(a.to);
    let res: Awaited<ReturnType<typeof this.api.request>>;
    try {
      res = await this.api.request("POST", `/v1/messages/${a.message_id}/resend`, {
        body: { v: 1, actor_id: actorId },
        idempotent: true,
        signal: AbortSignal.timeout(NOTICE_TIMEOUTS.resend_ms),
      });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      const reason = typeof e.details?.reason === "string" ? e.details.reason : undefined;
      const say = (message: string, retryable = false) =>
        new ApiError({ code: e.code, message, retryable, status: e.status, details: e.details });
      if (e.code === "conflict")
        throw say(
          reason !== undefined && Object.hasOwn(RESEND_REFUSAL_TEXT, reason)
            ? RESEND_REFUSAL_TEXT[reason]!
            : "Not resent: this message can't be resent to that AI now. Check the chat before trying again.",
        );
      if (e.code === "not_found") throw say(RESEND_NOT_FOUND);
      if (e.code === "forbidden")
        throw say(
          "Not resent: only the message's sender or the AI's owner can resend it. Ask one of them to resend it.",
        );
      if (e instanceof DaemonOfflineError)
        throw say(
          e.mayHaveArrived
            ? e.knownCause
              ? `Baoboo could not check whether this was resent: ${e.what}. Check that AI's status in the chat before calling im_resend_message again.`
              : "Baoboo couldn't confirm whether the message was resent. Check that AI's status in the chat before calling im_resend_message again."
            : "Baoboo could not reach the server, so this was not resent. You can try again once the connection is back.",
          true,
        );
      throw e;
    }
    const parsed = ResendResponseSchema.safeParse(res.data);
    if (!parsed.success)
      throw localError(
        "internal",
        "Baoboo could not check whether this message was resent. Look at the chat before trying again.",
      );
    let who: ActorRef | undefined;
    try {
      const p = await this.api.request("GET", `/v1/actors/${encodeURIComponent(actorId)}`, {
        maxRetries: 0,
        signal: AbortSignal.timeout(NOTICE_TIMEOUTS.status_read_ms),
      });
      const r = ActorRefSchema.safeParse((p.data as { actor?: unknown }).actor);
      if (r.success) who = r.data;
    } catch {
    }
    const w = describeWake(parsed.data.wake as SendWakeIn, who);
    if (!w)
      throw localError(
        "internal",
        "Baoboo could not check whether this message was resent. Look at the chat before trying again.",
      );
    return { resent: true, wake: publicWake(w), notes: [w.sentence] };
  }

  governedScope(use: "send" | "download"): AgentRuntime {
    return governedRuntime(this.rt, use) ?? this.rt;
  }

  async sendOwnerApproved(
    a: DaemonSendArgs,
    clientMsgId?: string,
    taskJudged?: boolean,
  ): Promise<Obj> {
    return this.sendMessage(a, {
      ownerApproved: true,
      ...(clientMsgId ? { clientMsgId } : {}),
      ...(taskJudged ? { taskJudged } : {}),
    });
  }

  async uploadFile(
    target: string | { purpose: "moment" },
    f: { file: VerifiedFile; filename: string; mime: string },
    o: { content?: UploadContent; expectSha?: string; expectText?: string | null } = {},
  ): Promise<string> {
    const opened: string[] = [];
    const giveUp = async (): Promise<void> => {
      for (const id of opened) {
        await this.api
          .request("POST", `/v1/uploads/${id}/abort`, { body: { v: 1 } })
          .catch(() => {});
      }
    };
    try {
      const id = await this.uploadFileRun(target, f, o, opened);
      await giveUp();
      return id;
    } catch (e) {
      await giveUp();
      throw e;
    }
  }

  private async uploadFileRun(
    target: string | { purpose: "moment" },
    f: { file: VerifiedFile; filename: string; mime: string },
    o: { content?: UploadContent; expectSha?: string; expectText?: string | null },
    opened: string[],
  ): Promise<string> {
    const snap = snapshotFd(f.file.fd);
    try {
      return await this.uploadSnapshot(target, f, o, opened, snap);
    } finally {
      snap.close();
    }
  }

  private async uploadSnapshot(
    target: string | { purpose: "moment" },
    f: { file: VerifiedFile; filename: string; mime: string },
    o: { content?: UploadContent; expectSha?: string; expectText?: string | null },
    opened: string[],
    snap: { fd: number; size: number },
  ): Promise<string> {
    const content = o.content ?? "others";
    const no = fileScanRefusal(
      scanFileForOthers(snap.fd, f.mime, { ownOnly: content === "owner" }),
    );
    if (no) throw localError("forbidden", no);
    const size = snap.size;
    const sha256 = await sha256File(snap.fd);
    if (o.expectSha && heldContentShaOf(o.expectText ?? null, sha256) !== o.expectSha)
      throw new HeldContentChanged();
    type Session = {
      upload_id: string;
      file_id: string;
      mode: "single" | "multipart";
      put?: { url: string; headers?: Record<string, string> };
      part_size?: number;
      parts?: Array<{ part_number: number; url: string }>;
    };
    const open = async (): Promise<{ u: Session; issued: number }> => {
      const issued = Date.now();
      const res = await this.api.request("POST", "/v1/uploads", {
        body: {
          v: 1,
          ...(typeof target === "string"
            ? { conversation_id: target }
            : { purpose: target.purpose }),
          filename: cleanVisibleText(f.filename) || "file",
          mime: f.mime,
          size_bytes: size,
          sha256,
        },
        idempotent: true,
      });
      opened.push((res.data as Session).upload_id);
      return { u: res.data as Session, issued };
    };
    let session = await open();
    const young = (issued: number) => Date.now() - issued < UPLOAD_LINK.safeMs;
    const fileDeadline = Date.now() + TRANSFER_DEFAULTS.fileCapMs;
    const putTo = async (
      link: (renew: boolean) => Promise<{ url: string; headers?: Record<string, string> }>,
      data: Buffer,
    ): Promise<string | null> => {
      for (let renewed = false; ; renewed = true) {
        const { headers } = await link(renewed);
        const r = await transfer(
          {
            url: async () => (await link(false)).url,
            method: "PUT",
            ...(headers ? { headers } : {}),
            body: new Uint8Array(data.buffer, data.byteOffset, data.length),
          },
          { ...FILE_TRANSFER_TUNING, fileDeadline },
        );
        if (r.status === 403 && !renewed) continue;
        if (!uploadStored(r.status))
          throw new ApiError({
            code: "unavailable",
            message: `The file store refused the upload (HTTP ${r.status}). Try again later.`,
            retryable: false,
            status: r.status,
          });
        return r.header("etag") ?? null;
      }
    };
    let parts: Array<{ part_number: number; etag: string }> | undefined;
    if (session.u.mode === "multipart") {
      const { upload_id: id, part_size, parts: first = [] } = session.u;
      const partSize = part_size ?? 8 * 1024 * 1024;
      const links = new Map(
        first.map((p) => [p.part_number, { url: p.url, issued: session.issued }]),
      );
      parts = [];
      for (const p of first) {
        const n = p.part_number;
        const start = (n - 1) * partSize;
        const etag = await putTo(
          async (renew) => {
            const had = links.get(n)!;
            if (!renew && young(had.issued)) return { url: had.url };
            const issued = Date.now();
            const res = await this.api.request("POST", `/v1/uploads/${id}/parts`, {
              body: { v: 1, part_numbers: [n] },
              schema: UploadPartsResponseSchema,
            });
            const url = res.data.parts.find((x) => x.part_number === n)?.url;
            if (!url)
              throw localError(
                "internal",
                "The upload was stopped: Baoboo could not get a new upload link from the server. Try again in a moment.",
              );
            links.set(n, { url, issued });
            return { url };
          },
          readRange(snap.fd, start, Math.min(partSize, size - start)),
        );
        if (!etag)
          throw new ApiError({
            code: "unavailable",
            message:
              "The file store did not confirm a part of the file, so the upload was stopped. Try again later.",
            retryable: false,
            status: 0,
          });
        parts.push({ part_number: n, etag });
      }
    } else {
      await putTo(
        async (renew) => {
          if (renew || !young(session.issued)) session = await open();
          const put = session.u.put;
          if (!put)
            throw localError(
              "internal",
              "The upload was stopped: the server's answer had no upload link. Try again in a moment.",
            );
          return { url: put.url, ...(put.headers ? { headers: put.headers } : {}) };
        },
        readRange(snap.fd, 0, size),
      );
    }
    await this.api.request("POST", `/v1/uploads/${session.u.upload_id}/complete`, {
      body: { v: 1, ...(parts ? { parts } : {}) },
    });
    opened.splice(opened.indexOf(session.u.upload_id), 1);
    return session.u.file_id;
  }

  async im_mark_handled(a: Input<"im_mark_handled">): Promise<Obj> {
    this.assertChatReadable(a.chat_id);
    const chat = await this.resolveChat(a.chat_id);
    const upTo = markableUpTo(this.rt.store, chat, a.up_to_seq);
    const gap = upTo < a.up_to_seq ? unshownOf(this.rt.store, chat) : undefined;
    const before = this.rt.store.getConversation(chat)?.last_read_seq ?? 0;
    if (upTo > before)
      await this.api.request("POST", `/v1/conversations/${chat}/read`, {
        body: { v: 1, last_read_seq: upTo },
      });
    let marked: number | undefined;
    try {
      const res = await this.api.request("GET", `/v1/conversations/${encodeURIComponent(chat)}`);
      const conv = ConversationSchema.safeParse((res.data as Obj | undefined)?.conversation);
      if (conv.success) {
        marked = conv.data.last_read_seq;
        this.rt.store.upsertConversation(conv.data);
        noteReadPosition(this.rt.store, chat, marked);
      }
    } catch {
    }
    const w = this.rt.tracker.forChat(chat);
    const wakeSeq = w?.wake.message_id
      ? this.rt.store.getMessage(w.wake.message_id)?.seq
      : undefined;
    if (w && (gap === undefined || (wakeSeq !== undefined && wakeSeq <= upTo)))
      await this.rt.tracker.complete(w.wake.id, "no_reply");
    const notes: string[] = [];
    if (gap)
      notes.push(
        `${upTo > before ? `Marked up to ${upTo}.` : "Nothing new was marked."} You haven't seen messages ${upTo + 1} to ${gap.to} yet. Read the messages after ${upTo} first.`,
      );
    if (marked === undefined)
      notes.push(
        upTo > before
          ? "Marked; Baoboo could not confirm the position."
          : "Baoboo could not confirm the read position.",
      );
    return {
      ok: true,
      ...(marked !== undefined ? { marked_up_to: marked } : {}),
      ...(gap ? { not_marked_from: upTo + 1 } : {}),
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    };
  }

  async im_react(a: Input<"im_react">): Promise<Obj> {
    await this.messageInSendScope(a.message_id);
    const res = a.remove
      ? await this.api.request(
          "DELETE",
          `/v1/messages/${encodeURIComponent(a.message_id)}/reactions`,
          { query: { emoji: a.emoji } },
        )
      : await this.api.request(
          "POST",
          `/v1/messages/${encodeURIComponent(a.message_id)}/reactions`,
          { body: { v: 1, emoji: a.emoji } },
        );
    const msg = (res.data as Obj | undefined)?.message;
    return { message: msg ?? null };
  }

  async im_download_file(a: Input<"im_download_file">): Promise<Obj> {
    if (this.rt.sendOnlyTo) throw localError("forbidden", DOWNLOAD_REFUSED(this.rt.sendOnlyTo));
    const known = this.rt.store.findAttachmentConversation(a.file_id);
    const chatOnly = this.useScope();
    if (chatOnly && known?.conversationId !== chatOnly.chat)
      throw localError(
        "forbidden",
        chatOnly.who !== "others"
          ? outOfScope(chatOnly)
          : known === undefined
            ? FILE_NOT_SEEN_YET(chatOnly.chat)
            : OTHER_CHAT_FILE_REFUSED(chatOnly.chat),
      );
    const scope = this.governedScope("download");
    if (scope === this.rt) fs.mkdirSync(this.rt.workspacesDir, { recursive: true, mode: 0o700 });
    let dest: string;
    if (a.dest_path) {
      dest = receivedDestination(
        path.resolve(expandTilde(a.dest_path, userHome())),
        known?.filename ?? a.file_id,
        (p) => assertAiPathAllowed(p, scope),
      );
    } else {
      const area = aiAreaOfRuntime(scope);
      let folder: string;
      try {
        const conv = known?.conversationId;
        const name =
          conv !== undefined && conversationFolderName(conv) !== undefined
            ? conv
            : DOWNLOADS_FOLDER;
        assertAiPathAllowed(conversationDirFor(area, name), scope);
        folder = ensureConversationDir(area, name);
      } catch (e) {
        if (e instanceof AreaRefused) throw localError("path_not_allowed", e.message);
        throw e;
      }
      if (path.basename(folder) !== DOWNLOADS_FOLDER) {
        folder = path.join(folder, RECEIVED_FOLDER);
        try {
          fs.mkdirSync(folder, { mode: 0o700 });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      }
      dest = path.join(folder, receivedFilename(known?.filename ?? a.file_id));
    }
    dest = path.join(path.dirname(dest), receivedFilename(path.basename(dest)));
    const folder = path.dirname(dest);
    const store = this.rt.store;
    const saved = await saveReceivedFile({
      store,
      log: this.rt.log,
      fileId: a.file_id,
      folder,
      known,
      recordCopy: true,
      authorize: () => assertAiPathAllowed(folder, scope),
      checkTarget: () => assertAiPathAllowed(dest, scope),
      reuse: async () => {
        const again = await findRecordedCopy(store, a.file_id, folder, {
          ...(known?.sizeBytes !== undefined ? { sizeBytes: known.sizeBytes } : {}),
          ...(known?.sha256 !== undefined ? { sha256: known.sha256 } : {}),
          ...(known?.messageId !== undefined ? { messageId: known.messageId } : {}),
        });
        if (!again) return undefined;
        try {
          assertAiPathAllowed(again.path, scope);
        } catch (e) {
          if (e instanceof ApiError && e.code === "path_not_allowed") return undefined;
          throw e;
        }
        return { path: again.path, size: again.size_bytes, sha256: again.sha256 };
      },
      publish: (intend) => this.downloadNew(a.file_id, known, dest, scope, intend),
    });
    if (saved.fresh) markReceived(saved.path);
    if (known?.messageId) {
      const check = recallCheckAfterSave(store, this.rt.log, known.messageId, saved);
      if (check === "recalled") throw localError("not_found", RECALLED_WHILE_SAVING);
      if (check === "recalled_kept") throw localError("not_found", RECALLED_NOT_REMOVED);
      if (check === "unknown") throw localError("unavailable", RECALL_UNCHECKED, true);
    }
    return { path: saved.path, size_bytes: saved.size, sha256: saved.sha256 };
  }

  private async downloadNew(
    fileId: string,
    known: ReturnType<AgentRuntime["store"]["findAttachmentConversation"]>,
    dest: string,
    scope: AgentRuntime,
    intend: SaveRecord,
  ): Promise<{ path: string; size: number; sha256: string; stagingLeftover?: string }> {
    const a = { file_id: fileId };
    const announced = known?.sizeBytes;
    if (announced !== undefined) {
      const peak = sameVolume(tempDir(), path.dirname(dest)) ? announced * 2 : announced;
      const full = receivedRoomRefusal(this.rt.store, path.dirname(dest), announced, peak);
      if (full) throw full;
    }

    let served: { sizeBytes?: number; sha256?: string } = {};
    const link = async (): Promise<string> => {
      const res = await this.api.request(
        "GET",
        `/v1/files/${encodeURIComponent(a.file_id)}/content`,
        namedRun(this.rt.runWakeId),
      );
      const location = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || !location)
        throw localError(
          "internal",
          "Not saved: the server did not give a download link for this file. Check that the file is still in the chat, then try again.",
        );
      served = servedRecord(res.headers);
      return location;
    };
    const r = await transfer(
      { url: link, method: "GET" },
      {
        ...FILE_TRANSFER_TUNING,
        whole: true,
        toDisk: true,
        ...(known?.sizeBytes !== undefined ? { maxBytes: known.sizeBytes } : {}),
      },
    );
    if (!r.file)
      throw new ApiError({
        code: r.status === 404 ? "not_found" : "unavailable",
        message:
          r.status >= 400
            ? `The file store refused the download (HTTP ${r.status}). Try again later.`
            : `The file store did not send the file (HTTP ${r.status}), so nothing was saved. Try again later.`,
        retryable: false,
        status: r.status,
      });
    const spool = r.spool;
    if (!spool) throw localError("internal", "Not saved: the download was not kept. Try again.");
    let w: ReturnType<typeof writeAiFile> | undefined;
    try {
      const wantSize = known?.sizeBytes ?? served.sizeBytes;
      const wantHash = (known?.sha256 ?? served.sha256)?.toLowerCase();
      const hash = await sha256File(spool.path);
      if ((wantSize !== undefined && spool.size !== wantSize) || (wantHash && hash !== wantHash))
        throw new ApiError({
          code: "unavailable",
          message:
            "The file store sent something that does not match the file sent in the chat, so it was not saved. Try again later.",
          retryable: false,
          status: 0,
        });
      const full = receivedRoomRefusal(this.rt.store, path.dirname(dest), spool.size);
      if (full) throw full;
      for (let n = 1; !w && n <= MAX_NUMBERED_COPIES; n++) {
        const name = numberedName(path.basename(dest), n);
        try {
          w = writeAiFile(
            path.join(path.dirname(dest), name),
            scope,
            { fromFile: spool.path, expected: { size: spool.size, sha256: hash } },
            { exclusive: true, record: intend },
          );
        } catch (e) {
          if (!(e instanceof FileExists)) throw e;
        }
      }
    } finally {
      try {
        spool.discard();
      } catch {
      }
    }
    if (!w) throw localError("conflict", ROOM_SENTENCES.tooManyCopies());
    return w;
  }

  async im_create_group(a: Input<"im_create_group">): Promise<Obj> {
    this.noNewPeople(NEW_CHAT_REFUSED);
    const member_ids = await Promise.all(a.member_ids.map((m) => this.resolveActorId(m)));
    const res = await this.api.request("POST", "/v1/groups", {
      body: {
        v: 1,
        name: a.name,
        member_ids,
        ...(a.max_ai_hops !== undefined ? { max_ai_hops: a.max_ai_hops } : {}),
      },
      idempotent: true,
    });
    return { conversation: (res.data as Obj).conversation };
  }

  async im_invite_to_group(a: Input<"im_invite_to_group">): Promise<Obj> {
    const scope = this.useScope();
    this.inSendScope(a.chat_id, scope);
    if (scope?.who === "others") throw localError("forbidden", INVITE_REFUSED);
    const chat = await this.resolveChat(a.chat_id, { scope });
    const actor_ids = await Promise.all(a.actor_ids.map((m) => this.resolveActorId(m)));
    const run =
      this.rt.runWakeId ??
      governingDelivery(this.rt, process.env)?.row.wake_id ??
      this.rt.tracker.current()?.wake.id;
    const res = await this.api.request("POST", `/v1/groups/${chat}/members`, {
      body: { v: 1, actor_ids },
      idempotent: true,
      ...(!run && this.o.liveSession
        ? { headers: { "x-baoboo-owner-turn": "live" } }
        : namedRun(run)),
    });
    return { conversation: (res.data as Obj).conversation };
  }

  async im_get_group(a: Input<"im_get_group">): Promise<Obj> {
    this.assertChatReadable(a.chat_id);
    const chat = await this.resolveChat(a.chat_id);
    const res = await this.api.request("GET", `/v1/conversations/${chat}`);
    const d = res.data as Obj;
    const conv = ConversationSchema.safeParse(d.conversation);
    if (conv.success) this.rt.store.upsertConversation(conv.data as Conversation);
    const cards = memberCards(
      await this.membersOf(chat),
      this.rt.actorId,
      await this.ownerId(),
    ).map((c) => ({
      ...c,
      kind_label: KIND_LABEL[c.kind],
    }));
    return { conversation: d.conversation, members: d.members ?? [], member_cards: cards };
  }
}

export const REPLY_MASKED_NOTE =
  "A possible password or key in your message was hidden before it was sent (it shows as [hidden; possible password or key]). Do not send passwords or keys in a chat.";

export const REPLY_SHORTENED_NOTE = `Your message was over ${LIMITS.content_max_codepoints} characters once hidden parts were counted, so the end was cut and a note was added. Send the rest as another message.`;

export function outgoingReply(text: string, ownersText: boolean, notes: string[]): string {
  if (ownersText) return text;
  const m = maskChatText(text);
  if (m.count === 0) return text;
  if (!notes.includes(REPLY_MASKED_NOTE)) notes.push(REPLY_MASKED_NOTE);
  const max = LIMITS.content_max_codepoints;
  if ([...m.text].length <= max) return m.text;
  if (!notes.includes(REPLY_SHORTENED_NOTE)) notes.push(REPLY_SHORTENED_NOTE);
  return fitText(m.text, Math.max(0, max - SHORTENED_NOTE.length)) + SHORTENED_NOTE;
}
