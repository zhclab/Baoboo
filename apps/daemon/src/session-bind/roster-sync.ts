// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import { execFile } from "../core/host-spawn.js";
import { ActorRefSchema, formatBaobooId, type ActorRef } from "@baoboo/protocol";
import type { DeviceKey } from "../core/keys.js";
import type { Logger } from "../core/logger.js";
import { errorMessage } from "../core/util.js";
import { ownUseText } from "../core/linux-limit.js";
import type { AgentRuntime } from "../mcp/runtime.js";
import { ApiError } from "../api/errors.js";
import { RosterStore, signRoster } from "./roster.js";
import { lookalikeIds } from "./roster-content.js";

export interface RosterPromptFriend {
  actor_id: string;
  name: string;
  baoboo_id: string;
  kind: "person" | "ai";
  own?: boolean;
  lookalike?: boolean;
}
export interface RosterPrompt {
  id: string;
  ai: {
    actor_id: string;
    baoboo_id: string;
    name?: string;
  };
  reason: "initial" | "new_friends";
  friends: RosterPromptFriend[];
  more?: number;
}
export interface RosterChannel {
  readonly kind?: "native-dialog" | "desktop-dialog" | "helper-dialog";
  readonly pageSize?: number;
  request(p: RosterPrompt): Promise<"allow" | "deny">;
}

export type NotifyFn = (title: string, body: string) => void;

export const macNotify: NotifyFn = (title, body) => {
  if (process.platform !== "darwin" || process.env.BAOBOO_NO_NOTIFY === "1") return;
  const esc = (s: string): string =>
    s
      .replace(/[\\"]/g, " ")
      .replace(/[\r\n]+/g, " ")
      .slice(0, 200);
  execFile(
    "osascript",
    ["-e", `display notification "${esc(body)}" with title "${esc(title)}"`],
    () => undefined,
  );
};

export function makeNotify(
  out: (l: string) => void,
  o: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exec?: (cmd: string, args: string[]) => void;
  } = {},
): NotifyFn {
  const plat = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const exec = o.exec ?? ((c, a) => void execFile(c, a, () => undefined));
  const clean = (s: string, n: number): string => s.replace(/[\r\n]+/g, " ").slice(0, n);
  return (title, body) => {
    out(`${title}: ${clean(body, 400)}`);
    if (env.BAOBOO_NO_NOTIFY === "1") return;
    if (plat === "darwin") macNotify(title, body);
    else if (plat === "linux" && (env.DISPLAY || env.WAYLAND_DISPLAY))
      exec("notify-send", ["--", clean(title, 80), clean(body, 200)]);
  };
}

export const ROSTER_PROMPT_PAGE = 20;

export const SEED_COMMAND = "baoboo allow";

export class RosterCoordinator {
  private readonly asked = new Set<string>();
  private prompting = false;
  private readonly alive = new Map<string, number>();
  private syncing: Promise<"ok" | "waiting"> | undefined;
  private followUp: Promise<"ok" | "waiting"> | undefined;
  friendIds: Set<string> | undefined;

  static readonly SETTLE_MS = 60_000;
  private readonly startedAt: number;
  private settleTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly o: {
      now?: () => number;
      settleMs?: number;
      boundAt?: () => number | undefined;
      rt: AgentRuntime;
      pairedAiName?: () => string | undefined;
      roster: RosterStore;
      key: DeviceKey;
      channel?: RosterChannel;
      notify?: NotifyFn;
      log: Logger;
      onChanged: () => void;
      onWaiting: (waiting: boolean) => void;
      testOnlyOldListWindow?: boolean;
    },
  ) {
    this.startedAt = (o.now ?? Date.now)();
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  stop(): void {
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
  }

  async idle(): Promise<void> {
    while (this.syncing || this.followUp || this.prompting) {
      if (this.followUp) await this.followUp;
      else if (this.syncing) await this.syncing;
      else await new Promise((r) => setTimeout(r, 10));
    }
  }

  private readonly writers = new Set<string>();
  private aiName: string | undefined;
  private initial: Set<string> | undefined;

  private async fetchFriends(): Promise<{
    owner: string | undefined;
    aiName: string | undefined;
    friends: ActorRef[];
    since: Map<string, number>;
  }> {
    const api = this.o.rt.api;
    const friends: ActorRef[] = [];
    const since = new Map<string, number>();
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const res = await api.request("GET", "/v1/friends", { query: { limit: 200, cursor } });
      const d = res.data as {
        friends?: Array<{ actor: unknown; since?: string }>;
        next_cursor?: string | null;
      };
      for (const f of d.friends ?? []) {
        const a = ActorRefSchema.safeParse(f.actor);
        if (!a.success) continue;
        friends.push(a.data);
        const t = f.since ? Date.parse(f.since) : NaN;
        if (!Number.isNaN(t)) since.set(a.data.id.toLowerCase(), t);
      }
      if (!d.next_cursor) break;
      cursor = d.next_cursor;
    }
    const me = await api.request("GET", "/v1/me");
    const owner = (me.data as { owner?: { id?: string } }).owner?.id;
    return { owner, aiName: this.o.pairedAiName?.(), friends, since };
  }

  private async push(): Promise<void> {
    const cur = this.o.roster.current();
    if (!cur) return;
    const s = signRoster(this.o.key, this.o.rt.actorId, cur.counter, cur.roster);
    await this.o.rt.api.request("PUT", `/v1/agents/${this.o.rt.actorId}/roster`, {
      body: {
        v: 1,
        counter: s.counter,
        roster: s.roster,
        signer_public_key: s.signer_public_key,
        signature: s.signature,
      },
    });
  }

  private async dropGone(
    wanted: Map<string, ActorRef | "owner">,
    onRoster: string[],
  ): Promise<void> {
    const now = Date.now();
    const ids = new Set([...wanted.keys(), ...onRoster]);
    for (const id of ids) {
      if (now - (this.alive.get(id) ?? 0) < 10 * 60_000) continue;
      try {
        await this.o.rt.api.request("GET", `/v1/actors/${encodeURIComponent(id)}`, {
          maxRetries: 0,
        });
        this.alive.set(id, now);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          wanted.delete(id);
          this.o.log.info("roster: a friend no longer exists (deleted)", {});
        }
      }
    }
  }

  async removeFriend(actorId: string, reason: string): Promise<boolean> {
    const id = actorId.toLowerCase();
    this.friendIds?.delete(id);
    this.asked.delete(id);
    const cur = this.o.roster.current();
    if (!cur?.roster.includes(id)) return false;
    this.o.roster.create(
      this.o.key,
      cur.roster.filter((x) => x !== id),
      "friend-removed",
      { ids: [id], reason },
    );
    await this.push().catch((e) =>
      this.o.log.warn("could not publish the roster", { error: errorMessage(e) }),
    );
    this.o.log.info("roster shrunk: a friend was removed", { reason });
    this.o.onChanged();
    return true;
  }

  sync(why: string, forId?: string): Promise<"ok" | "waiting"> {
    if (forId) this.writers.add(forId.toLowerCase());
    if (this.syncing && !forId) {
      this.followUp ??= this.syncing.then(() => {
        this.followUp = undefined;
        return this.sync(why, forId);
      });
      return this.followUp;
    }
    if (this.syncing) return this.syncing;
    this.syncing = this.doSync(why, forId?.toLowerCase())
      .catch((e): "ok" | "waiting" => {
        try {
          this.o.log.warn("roster sync failed", { why, error: errorMessage(e) });
        } catch {
        }
        return "waiting";
      })
      .finally(() => (this.syncing = undefined));
    return this.syncing;
  }

  private async doSync(why: string, forId?: string): Promise<"ok" | "waiting"> {
    let fetched: Awaited<ReturnType<RosterCoordinator["fetchFriends"]>>;
    try {
      fetched = await this.fetchFriends();
    } catch (e) {
      this.o.log.info("roster sync: cannot read the friends", { why, error: errorMessage(e) });
      return this.o.roster.current() ? "ok" : "waiting";
    }
    if (!this.o.roster.serverAgrees(fetched.owner))
      this.o.log.warn(
        "the server names a different owner than the one recorded at pairing; ignored",
        {},
      );
    const ownerId = fetched.owner?.toLowerCase();
    const wanted = new Map<string, ActorRef | "owner">();
    for (const f of fetched.friends)
      if (f.id.toLowerCase() !== ownerId) wanted.set(f.id.toLowerCase(), f);
    await this.dropGone(wanted, this.o.roster.current()?.roster ?? []);
    this.friendIds = new Set(wanted.keys());

    const cur = this.o.roster.current();
    if (cur) {
      const keep = cur.roster.filter((id) => wanted.has(id));
      if (keep.length !== cur.roster.length) {
        this.o.roster.create(this.o.key, keep, "sync-shrink");
        await this.push().catch((e) =>
          this.o.log.warn("could not publish the roster", { error: errorMessage(e) }),
        );
        this.o.log.info("roster shrunk: someone is no longer a friend", { why });
        this.o.onChanged();
      }
    }
    const now = this.o.roster.current();
    const have = new Set(now?.roster ?? []);
    const toAdd = [...wanted.keys()].filter((id) => !have.has(id));
    if (toAdd.length === 0 || !this.o.testOnlyOldListWindow) {
      this.o.onWaiting(false);
      return "ok";
    }
    this.o.onWaiting(true);
    if (forId) this.writers.add(forId);
    const isSibling = (id: string): boolean => {
      const w = wanted.get(id);
      return (
        !!w &&
        w !== "owner" &&
        w.type === "agent" &&
        !!ownerId &&
        w.owner_actor_id?.toLowerCase() === ownerId
      );
    };
    if (!cur && !this.initial) this.initial = new Set(toAdd.filter((id) => !isSibling(id)));
    const eligible = toAdd.filter((id) => this.writers.has(id) || this.initial?.has(id));
    const fresh = eligible.filter((id) => !this.asked.has(id));
    if (fresh.length === 0 || this.prompting) return "waiting";
    const settleMs = this.o.settleMs ?? RosterCoordinator.SETTLE_MS;
    const wait = why.startsWith("binding confirmed") ? 0 : this.startedAt + settleMs - this.now();
    if (wait > 0) {
      if (!this.settleTimer) {
        this.settleTimer = setTimeout(() => {
          this.settleTimer = undefined;
          void this.sync("start settled", forId);
        }, wait + 50);
        this.settleTimer.unref?.();
      }
      return "waiting";
    }
    const shown = fresh.slice(0, this.o.channel?.pageSize ?? ROSTER_PROMPT_PAGE);
    const more = fresh.length - shown.length;
    for (const id of shown) this.asked.add(id);

    const alike = lookalikeIds(
      [...wanted.entries()].flatMap(([id, w]) =>
        w === "owner" ? [] : [{ id, name: w.display_name }],
      ),
    );
    const list: RosterPromptFriend[] = shown.map((id) => {
      const w = wanted.get(id)!;
      return w === "owner"
        ? { actor_id: id, name: "You (the owner)", baoboo_id: "", kind: "person" as const }
        : {
            actor_id: id,
            name: w.display_name,
            baoboo_id: formatBaobooId(w.handle),
            kind: w.type === "agent" ? ("ai" as const) : ("person" as const),
            ...(w.type === "agent" && ownerId && w.owner_actor_id?.toLowerCase() === ownerId
              ? { own: true }
              : {}),
            ...(alike.has(id) ? { lookalike: true } : {}),
          };
    });
    this.aiName = fetched.aiName;
    if (!this.o.channel) {
      (this.o.notify ?? macNotify)(
        "Baoboo: allow friends to reach your AI",
        ownUseText(
          `${fresh.length} ${fresh.length === 1 ? "friend is" : "friends are"} waiting for you to allow them to reach your shared conversation. Run: ${SEED_COMMAND}`,
        ),
      );
      return "waiting";
    }
    this.prompting = true;
    void this.runPrompt(now, list, more);
    return "waiting";
  }

  private async runPrompt(
    now: { roster: string[] } | undefined,
    list: RosterPromptFriend[],
    more: number,
  ): Promise<void> {
    try {
      const shownAt = this.now();
      const answer = await this.o.channel!.request({
        id: crypto.randomBytes(16).toString("hex"),
        ai: {
          actor_id: this.o.rt.actorId,
          baoboo_id: formatBaobooId(this.o.rt.handle),
          ...(this.aiName ? { name: this.aiName } : {}),
        },
        reason: now ? "new_friends" : "initial",
        friends: list,
        ...(more > 0 ? { more } : {}),
      });
      const dwell = this.now() - shownAt;
      if (answer !== "allow") {
        this.o.log.info("roster: the owner chose Not now", { count: list.length });
        return;
      }
      if (!this.o.testOnlyOldListWindow) return;
      const cur = this.o.roster.current();
      this.o.roster.create(
        this.o.key,
        [...(cur?.roster ?? []), ...list.map((f) => f.actor_id)],
        this.o.channel?.kind ?? "native-dialog",
        { ids: list.map((f) => f.actor_id), dwell_ms: dwell },
      );
      await this.push().catch((e) =>
        this.o.log.warn("could not publish the roster", { error: errorMessage(e) }),
      );
      this.o.log.info("roster signed after the owner's Allow", { added: list.length });
      this.o.onChanged();
    } catch (e) {
      this.o.log.warn("roster prompt failed", { error: errorMessage(e) });
      return;
    } finally {
      this.prompting = false;
    }
    await this.sync("after allow");
  }
}
