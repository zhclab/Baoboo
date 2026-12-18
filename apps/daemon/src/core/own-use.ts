// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { namedRun } from "../api/run-read.js";
import {
  OWN_USE_REFUSED_OWNER_LINE,
  MessageSchema,
  type Message,
  type Wake,
} from "@baoboo/protocol";
import type { ApiClient } from "../api/client.js";
import { ApiError } from "../api/errors.js";
import type { Store } from "./store.js";
import { pinnedOwnerOf } from "../session-bind/roster.js";
import { measuredForOthers, scheduleOwnerTrigger } from "./peer-admission.js";
import { nullLogger, type Logger } from "./logger.js";
import { errorMessage } from "./util.js";

export { ownUsePlatform } from "./own-use-platform.js";

const UNMEASURED = measuredForOthers({ dataDir: "", driver: undefined, bin: undefined });

export const OWNER_PIN_KEY = "bind.owner_id";

export type OwnUseVerdict =
  | { admit: true; why: "confinable_computer" | "owner" }
  | { admit: false; why: "friend" | "ai" | "no_sender" | "schedule" }
  | { admit: "unknown"; why: "owner_unknown" | "message_unavailable" | "measure_unavailable" };

export function ownUseAdmission(i: {
  ownUseOnly: boolean;
  pinnedOwner: string | undefined;
  sender: { id: string; type: string } | undefined;
  schedule: boolean;
  messageUnavailable?: boolean;
}): OwnUseVerdict {
  if (!i.ownUseOnly) return { admit: true, why: "confinable_computer" };
  if (i.messageUnavailable) return { admit: "unknown", why: "message_unavailable" };
  if (!i.sender) {
    if (!i.schedule) return { admit: false, why: "no_sender" };
    return i.pinnedOwner
      ? { admit: false, why: "schedule" }
      : { admit: "unknown", why: "owner_unknown" };
  }
  if (i.sender.type !== "human") return { admit: false, why: "ai" };
  if (!i.pinnedOwner) return { admit: "unknown", why: "owner_unknown" };
  return i.sender.id.toLowerCase() === i.pinnedOwner.toLowerCase()
    ? { admit: true, why: "owner" }
    : { admit: false, why: "friend" };
}

export interface OwnUseGateOptions {
  api: ApiClient;
  store: Store;
  log?: Logger;
  othersMeasured?: (() => Promise<boolean>) & {
    reason?: () => Promise<"own_use_only" | "host_unchecked" | "unknown">;
  };
  tellOwner?: (line: string) => void;
  askOpen?: () => Promise<boolean>;
}

export class OwnUseGate {
  private readonly log: Logger;
  private told = 0;
  private readonly refused = new Set<string>();

  constructor(private readonly o: OwnUseGateOptions) {
    this.log = o.log ?? nullLogger;
  }

  async active(): Promise<boolean> {
    try {
      if (await (this.o.othersMeasured ?? UNMEASURED)()) return false;
      return !((await this.o.askOpen?.()) ?? false);
    } catch {
      return true;
    }
  }

  async owner(): Promise<string | undefined> {
    return pinnedOwnerOf(this.o.store);
  }

  private async message(
    id: string | null | undefined,
    wakeId?: string,
  ): Promise<{ kind: "found"; m: Message } | { kind: "gone" } | { kind: "unavailable" }> {
    if (!id) return { kind: "gone" };
    const found = (m: Message) =>
      m.revoked_at ? ({ kind: "gone" } as const) : ({ kind: "found", m } as const);
    const local = this.o.store.getMessage(id);
    if (local) return found(local);
    try {
      const res = await this.o.api.request("GET", `/v1/messages/${id}`, {
        maxRetries: 1,
        ...namedRun(wakeId),
      });
      const m = MessageSchema.safeParse((res.data as { message?: unknown }).message);
      if (m.success) {
        this.o.store.upsertMessage(m.data);
        return found(m.data);
      }
      this.log.warn("own use: the message answer could not be read; nothing is decided", {
        message_id: id,
      });
      return { kind: "unavailable" };
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return { kind: "gone" };
      this.log.warn("own use: cannot load the message; nothing is decided", {
        error: errorMessage(e),
      });
      return { kind: "unavailable" };
    }
  }

  async verdict(wake: Wake): Promise<OwnUseVerdict> {
    if (!(await this.active()))
      return ownUseAdmission({
        ownUseOnly: false,
        pinnedOwner: undefined,
        sender: undefined,
        schedule: false,
      });
    const schedule = wake.reason === "schedule";
    const msg =
      schedule && !wake.message_id
        ? ({ kind: "gone" } as const)
        : await this.message(wake.message_id, wake.id);
    return ownUseAdmission({
      ownUseOnly: true,
      pinnedOwner: await this.owner(),
      sender:
        msg.kind === "found"
          ? { id: msg.m.sender.id, type: msg.m.sender.type }
          : scheduleOwnerTrigger(wake as Parameters<typeof scheduleOwnerTrigger>[0])?.sender,
      schedule,
      messageUnavailable: msg.kind === "unavailable",
    });
  }

  async check(wake: Wake): Promise<"run" | "refused" | "left"> {
    if (!(await this.active())) return "run";
    const v = await this.verdict(wake);
    if (v.admit === true) return "run";
    if (v.admit === "unknown") {
      this.log.warn("own use: not decidable now; nothing runs", { wake_id: wake.id, why: v.why });
      return "left";
    }
    if ((await this.refusalReason()) === "unknown") {
      this.log.warn("own use: cannot tell whether this computer is measured; nothing runs", {
        wake_id: wake.id,
      });
      return "left";
    }
    await this.refuse(wake, v.why);
    return "refused";
  }

  async refuse(wake: Wake, why: string): Promise<void> {
    if (this.refused.has(wake.id)) return;
    if (this.refused.size > 5000) this.refused.clear();
    this.refused.add(wake.id);
    this.log.warn("own use: refused a message from someone other than the owner", {
      wake_id: wake.id,
      why,
    });
    if (this.told++ < 20) this.o.tellOwner?.(OWN_USE_REFUSED_OWNER_LINE);
    try {
      await this.o.api.request("POST", `/v1/wakes/${wake.id}/claim`, {
        body: { v: 1, driver: "other", tier: 2 },
        maxRetries: 0,
      });
    } catch (e) {
      this.log.info("own use: could not claim the refused wake", {
        wake_id: wake.id,
        error: errorMessage(e),
      });
      return;
    }
    await this.endRefused(wake.id);
  }

  async refusalReason(): Promise<"own_use_only" | "host_unchecked" | "unknown"> {
    try {
      return (await this.o.othersMeasured?.reason?.()) ?? "own_use_only";
    } catch {
      return "own_use_only";
    }
  }

  async endRefused(wakeId: string): Promise<void> {
    await this.o.api
      .request("POST", `/v1/wakes/${wakeId}/status`, {
        body: {
          v: 1,
          phase: "unreachable",
          reason: await this.refusalReason().then((r) => (r === "unknown" ? "own_use_only" : r)),
        },
        maxRetries: 1,
      })
      .catch((e: unknown) =>
        this.log.warn("own use: status not posted", { error: errorMessage(e) }),
      );
    await this.o.api
      .request("POST", `/v1/wakes/${wakeId}/done`, {
        body: { v: 1, outcome: "no_reply", delivery: "unsupported" },
        maxRetries: 2,
      })
      .catch((e: unknown) => this.log.warn("own use: done not posted", { error: errorMessage(e) }));
  }
}
