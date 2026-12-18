// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { CLI } from "@baoboo/protocol";
import { isOwnUseOnly, ownUseOnlySentence } from "../core/linux-limit.js";
import { oneLine } from "../core/util.js";
import type { Store } from "../core/store.js";

const KEY = "bind.waiting";
export interface WaitingFriend {
  id: string;
  name: string;
  handle: string;
  since: string;
}

export function readWaiting(store: Pick<Store, "getKv">): WaitingFriend[] {
  try {
    const v = JSON.parse(store.getKv(KEY) ?? "[]") as unknown;
    return Array.isArray(v)
      ? v.filter(
          (x): x is WaitingFriend =>
            !!x &&
            typeof x.id === "string" &&
            typeof x.name === "string" &&
            typeof x.handle === "string",
        )
      : [];
  } catch {
    return [];
  }
}

export function writeWaiting(store: Pick<Store, "setKv" | "getKv">, list: WaitingFriend[]): void {
  const s = JSON.stringify(list.slice(0, 50));
  if (store.getKv(KEY) !== s) store.setKv(KEY, s);
}

export function waitingSentence(
  list: WaitingFriend[],
  fmt: (h: string) => string,
  platform: NodeJS.Platform = process.platform,
): string {
  const names = list
    .slice(0, 5)
    .map((f) => oneLine(`${f.name} (${fmt(f.handle)})`))
    .join(", ");
  const more = list.length > 5 ? ` and ${list.length - 5} more` : "";
  if (isOwnUseOnly(platform))
    return `${list.length} ${list.length === 1 ? "friend" : "friends"} wrote to your AI and got no answer: ${names}${more}. ${ownUseOnlySentence(platform)}`;
  return `${list.length} ${list.length === 1 ? "friend is" : "friends are"} waiting for you to allow them to reach the shared conversation: ${names}${more}. Run \`${CLI.allowFriends}\` to review them.`;
}
