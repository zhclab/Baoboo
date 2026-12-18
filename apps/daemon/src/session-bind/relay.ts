// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import net from "node:net";
import { randomUUID } from "node:crypto";
import type { Store } from "../core/store.js";
import type { Logger } from "../core/logger.js";
import { nullLogger } from "../core/logger.js";
import { BindStore } from "./bind-store.js";

export const RELAY_BEAT_MS = 1000;
export const RELAY_ALIVE_MS = 3500;

export function writeToInbox(
  socketPath: string,
  token: string | undefined,
  text: string,
  timeoutMs = 10_000,
): Promise<void> {
  const line = JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n";
  return new Promise<void>((resolve, reject) => {
    const c = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      c.destroy();
      reject(new Error("timed out delivering to the conversation"));
    }, timeoutMs);
    c.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    c.once("connect", () => {
      if (token) c.write(JSON.stringify({ type: "auth", token }) + "\n");
      c.write(line, (err) => {
        clearTimeout(timer);
        if (err) return reject(err);
        c.end();
        resolve();
      });
    });
    c.on("data", () => undefined);
  });
}

export class InboxRelay {
  private readonly bs: BindStore;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly log: Logger;

  constructor(
    store: Store,
    private readonly env: NodeJS.ProcessEnv = process.env,
    log?: Logger,
    private readonly pollMs = 150,
  ) {
    this.bs = new BindStore(store);
    this.log = log ?? nullLogger;
  }

  static applicable(env: NodeJS.ProcessEnv = process.env): boolean {
    return !!env.CLAUDE_CODE_SESSION_ID && !!env.CLAUDE_CODE_MESSAGING_SOCKET;
  }

  start(): void {
    if (this.timer || !InboxRelay.applicable(this.env)) return;
    let last = 0;
    this.timer = setInterval(() => {
      if (Date.now() - last >= RELAY_BEAT_MS) {
        last = Date.now();
        try {
          this.bs.relayBeat(this.env.CLAUDE_CODE_SESSION_ID!);
        } catch {
        }
      }
      void this.pump();
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const sid = this.env.CLAUDE_CODE_SESSION_ID!;
      for (const m of this.bs.relayPending(sid)) {
        if (!this.bs.relayClaim(m.id)) continue;
        try {
          await writeToInbox(
            this.env.CLAUDE_CODE_MESSAGING_SOCKET!,
            this.env.CLAUDE_CODE_MESSAGING_TOKEN,
            m.text,
          );
          this.bs.relayMark(m.id, "written");
        } catch (e) {
          this.bs.relayMark(m.id, "failed", e instanceof Error ? e.message : String(e));
          this.log.warn("relay could not write", {
            error: e instanceof Error ? e.message : String(e),
          });
        }
      }
    } catch {
    } finally {
      this.busy = false;
    }
  }
}

export class StoreRelay {
  private readonly bs: BindStore;
  constructor(
    store: Store,
    private readonly o: { aliveMs?: number; waitMs?: number; pollMs?: number } = {},
  ) {
    this.bs = new BindStore(store);
  }

  available(sessionId: string): boolean {
    return this.bs.relayAlive(sessionId, this.o.aliveMs ?? RELAY_ALIVE_MS);
  }

  async send(sessionId: string, text: string): Promise<void> {
    const id = randomUUID();
    this.bs.relayPut(id, sessionId, text);
    const deadline = Date.now() + (this.o.waitMs ?? 5000);
    for (;;) {
      const st = this.bs.relayState(id);
      if (st?.state === "written") return;
      if (st?.state === "failed") throw new Error(st.error ?? "the relay could not write");
      if (Date.now() > deadline && st?.state !== "writing") {
        if (this.bs.relayAbandon(id))
          throw new Error("the relay did not pick the message up in time");
      } else if (Date.now() > deadline + 15_000) throw new Error("the relay is stuck writing");
      await new Promise((r) => setTimeout(r, this.o.pollMs ?? 50));
    }
  }
}
