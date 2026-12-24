// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { connectRunner, type RunnerClient } from "../core/runner-sock.js";
import type { Store } from "../core/store.js";

export const OFFLINE_MESSAGE =
  "Baoboo's background program is not running on this computer, so nothing was handed over. To start it, run this in a terminal:\n  baoboo run";

export class TeamLink {
  private client: RunnerClient | undefined;
  private secret: string | undefined;
  private connecting: Promise<boolean> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly home: string,
    private readonly o: { retryMs?: number; connect?: typeof connectRunner } = {},
  ) {}

  start(): void {
    void this.ensure();
    this.timer = setInterval(() => void this.ensure(), this.o.retryMs ?? 10_000);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
    this.client?.close();
    this.client = undefined;
    this.secret = undefined;
  }

  private ensure(): Promise<boolean> {
    if (this.client && this.secret) return Promise.resolve(true);
    if (this.stopped) return Promise.resolve(false);
    this.connecting ??= (async () => {
      try {
        const c = await (this.o.connect ?? connectRunner)(this.home, { timeoutMs: 3000 });
        if (!c.ok) return false;
        let r: { ok?: unknown; secret?: unknown };
        try {
          r = await c.client.request<{ ok?: unknown; secret?: unknown }>(
            "team_register",
            {},
            10_000,
          );
        } catch {
          c.client.close();
          return false;
        }
        if (r.ok !== true || typeof r.secret !== "string") {
          c.client.close();
          return false;
        }
        this.client = c.client;
        this.secret = r.secret;
        c.client.onClose(() => {
          if (this.client === c.client) {
            this.client = undefined;
            this.secret = undefined;
          }
        });
        return true;
      } finally {
        this.connecting = undefined;
      }
    })();
    return this.connecting;
  }

  async request(
    cmd: "team_handover" | "team_result" | "team_taint",
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    if (!(await this.ensure()) || !this.client || !this.secret)
      return { ok: false, reason: "member_offline", message: OFFLINE_MESSAGE };
    try {
      return await this.client.request<Record<string, unknown>>(
        cmd,
        { ...args, secret: this.secret },
        timeoutMs,
      );
    } catch (e) {
      return {
        ok: false,
        reason: "member_offline",
        message: `The background program did not answer (${(e as Error).message}).`,
      };
    }
  }
}

const shared = new Map<string, TeamLink>();
export function teamLink(home: string): TeamLink {
  let l = shared.get(home);
  if (!l) {
    l = new TeamLink(home);
    shared.set(home, l);
    l.start();
  }
  return l;
}

export function recordSessionTaint(store: Store, sessionId: string, why: string): void {
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS team_session_taint (session_id TEXT NOT NULL, why TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (session_id, why))",
  );
  store.db
    .prepare("INSERT OR IGNORE INTO team_session_taint (session_id, why, at) VALUES (?, ?, ?)")
    .run(sessionId, why, new Date().toISOString());
}
