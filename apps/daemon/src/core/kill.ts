// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { EventEmitter } from "node:events";
import { AgentStateSchema, type HelloAgentState } from "@baoboo/protocol";
import type { Store } from "./store.js";
import { nullLogger, type Logger } from "./logger.js";

export interface KillState {
  killed: boolean;
  killed_at: string | null;
  killed_reason: string | null;
}

const KEY = "agent_state";
const ALIVE: KillState = { killed: false, killed_at: null, killed_reason: null };

type Events = { killed: [KillState]; resumed: [] };

export class KillSwitch extends EventEmitter<Events> {
  private current: KillState;

  constructor(
    private readonly store: Store,
    private readonly log: Logger = nullLogger,
  ) {
    super();
    this.current = this.load();
  }

  private load(): KillState {
    try {
      const raw = this.store.getKv(KEY);
      return raw ? { ...ALIVE, ...(JSON.parse(raw) as Partial<KillState>) } : ALIVE;
    } catch {
      return ALIVE;
    }
  }

  get state(): KillState {
    return this.current;
  }
  get killed(): boolean {
    return this.current.killed;
  }

  applyHello(state: HelloAgentState): void {
    if (state.killed) this.kill({ killed_at: state.killed_at, killed_reason: null });
    else this.resume();
  }

  applyAgentState(raw: unknown): void {
    const p = AgentStateSchema.safeParse(raw);
    if (!p.success) return;
    if (p.data.killed)
      this.kill({ killed_at: p.data.killed_at, killed_reason: p.data.killed_reason });
    else this.resume();
  }

  applyKilledEvent(payload: Record<string, unknown>): void {
    this.kill({
      killed_at: typeof payload.killed_at === "string" ? payload.killed_at : null,
      killed_reason: typeof payload.reason === "string" ? payload.reason : null,
    });
  }

  kill(info: { killed_at?: string | null; killed_reason?: string | null } = {}): void {
    const was = this.current.killed;
    this.current = {
      killed: true,
      killed_at: info.killed_at ?? this.current.killed_at ?? new Date().toISOString(),
      killed_reason: info.killed_reason ?? this.current.killed_reason,
    };
    this.store.setKv(KEY, JSON.stringify(this.current));
    if (!was) this.log.warn("this AI was stopped by its owner", { ...this.current });
    this.emit("killed", this.current);
  }

  resume(): void {
    if (!this.current.killed) return;
    this.current = ALIVE;
    this.store.setKv(KEY, JSON.stringify(this.current));
    this.log.info("this AI was resumed by its owner");
    this.emit("resumed");
  }
}
