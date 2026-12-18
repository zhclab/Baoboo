// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";

export const FRIEND_LIMIT_KINDS = [
  "sent_many",
  "same_person",
  "target_busy",
  "tries",
  "new_account",
] as const;
export type FriendLimitKind = (typeof FRIEND_LIMIT_KINDS)[number];

export const FRIEND_LIMIT_BUCKETS: Readonly<Record<string, FriendLimitKind>> = {
  friend_req_hour: "sent_many",
  friend_req_day: "sent_many",
  friend_req_ai_day: "sent_many",
  friend_req_pair_day: "same_person",
  friend_req_target_day: "target_busy",
  friend_req_try_hour: "tries",
  friend_req_target_stranger_day: "target_busy",
  friend_req_new_day: "new_account",
};

export const FriendLimitDetailsSchema = z.object({
  friend_limit: z.enum(FRIEND_LIMIT_KINDS),
  retry_at: z.iso.datetime({ offset: true }),
});
export type FriendLimitDetails = z.infer<typeof FriendLimitDetailsSchema>;

export const FRIEND_LIMIT_TEXT: Readonly<Record<FriendLimitKind, string>> = {
  sent_many: "You have sent a lot of friend requests. You can send the next one at {time}.",
  same_person: "You've reached the 24-hour limit for requests to {name}. Try again at {time}.",
  target_busy:
    "{name} has reached the 24-hour limit for incoming friend requests. Try again at {time}.",
  tries: "That's a lot of friend requests tried this hour. You can try again at {time}.",
  new_account:
    "New accounts can add 5 people they don't know yet each day. You can send the next at {time}.",
};

export function friendLimitShownAt(retryAt: string): Date {
  const ms = Date.parse(retryAt);
  return new Date(Math.ceil(ms / 60_000) * 60_000);
}

export function friendLimitText(kind: FriendLimitKind, p: { name: string; time: string }): string {
  return FRIEND_LIMIT_TEXT[kind].replaceAll("{name}", p.name).replaceAll("{time}", p.time);
}
