// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { listProcesses, type ProcRow } from "../core/proc.js";
import { codexHomeDir } from "../core/host-config.js";
import { spawn } from "../core/host-spawn.js";
import fs from "node:fs";
import path from "node:path";
import { codexIdle, extractCodexTurn, threadModel, type RolloutRecord } from "./codex-rollout.js";
import { readRecordsFrom } from "./transcript.js";
import { codexAppIn, codexProcessVerdict, needsExeForCodex } from "./presence.js";
import {
  CODEX_BOUNDS,
  CodexCodriveDelivery,
  type CodexDeliveryDeps,
  type CodexHolderFacts,
  type CodexReports,
  type CodexServerPortLike,
} from "./codex-codrive.js";

export interface CodexCodriveWiring {
  findHolder(): Promise<CodexHolderFacts>;
  isMeasured(h: CodexHolderFacts): boolean;
  server?(): Promise<CodexServerPortLike>;
  withdraw?: CodexDeliveryDeps["withdraw"];
  bounds?: CodexDeliveryDeps["bounds"];
}
import type {
  BoundSession,
  HostCapabilities,
  ResumeRequest,
  ResumeResult,
  SessionHost,
  SessionProbe,
  SessionState,
  TurnResult,
  TurnSnapshot,
  TurnWait,
} from "./types.js";
import { stopwatchForPoll } from "../core/awake.js";

export interface CodexHostDeps {
  binding: BoundSession;
  liveEnabled?: boolean;
  platform?: NodeJS.Platform;
  codexHome?: string;
  codexBin?: string;
  resumeRunner?: (req: ResumeRequest) => Promise<ResumeResult>;
  processList?: () => Array<Pick<ProcRow, "args" | "exe">> | undefined;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  codrive?: CodexCodriveWiring;
}

export class CodexHost implements SessionHost {
  readonly id = "codex" as const;
  constructor(private readonly d: CodexHostDeps) {}

  private get platform(): NodeJS.Platform {
    return this.d.platform ?? process.platform;
  }

  capabilities(): HostCapabilities {
    if (this.platform === "win32") {
      const why = "Sharing a Codex conversation is not available on Windows yet.";
      return { live: false, resume: false, reasons: { live: why, resume: why } };
    }
    return {
      live: !!this.d.liveEnabled,
      resume: true,
      reasons: this.d.liveEnabled
        ? {}
        : {
            live: "Friends' messages can't go into an open Codex conversation yet. Close it there, and Baoboo picks up the waiting messages.",
          },
    };
  }

  private rollout(): string | undefined {
    const root = path.join(
      this.d.binding.hostDir ?? this.d.codexHome ?? codexHomeDir(),
      "sessions",
    );
    const id = this.d.binding.nativeSessionId;
    const walk = (dir: string, depth: number): string | undefined => {
      let names: fs.Dirent[];
      try {
        names = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return undefined;
      }
      for (const n of names) {
        const p = path.join(dir, n.name);
        if (n.isFile() && n.name.endsWith(`${id}.jsonl`)) return p;
        if (n.isDirectory() && depth < 4) {
          const r = walk(p, depth + 1);
          if (r) return r;
        }
      }
      return undefined;
    };
    return walk(root, 0);
  }

  private processes(): Array<Pick<ProcRow, "args" | "exe">> | undefined {
    if (this.d.processList) return this.d.processList();
    return listProcesses(needsExeForCodex);
  }

  async detect(nativeId: string): Promise<SessionState> {
    const procs = this.processes();
    if (!procs) return "unknown";
    if (procs.some((c) => c.args.includes(nativeId))) return "open";
    if (procs.some((c) => codexProcessVerdict(c) !== "not_codex")) return "unknown";
    return "closed";
  }

  async probe(): Promise<SessionProbe> {
    if (!this.rollout()) return { state: "closed", stale: "missing" };
    if (this.d.codrive) {
      try {
        const h = await this.d.codrive.findHolder();
        return {
          state: h.kind === "none" ? "closed" : "open",
          ...(h.version ? { version: h.version } : {}),
        };
      } catch {
        return { state: "open" };
      }
    }
    const state = await this.detect(this.d.binding.nativeSessionId);
    return state === "unknown" && codexAppIn(this.processes() ?? undefined)
      ? { state, reason: "host_app_open" }
      : { state };
  }

  get codriveWired(): boolean {
    return !!this.d.codrive;
  }
  get promptMs(): number {
    return this.d.codrive?.bounds?.promptMs ?? CODEX_BOUNDS.promptMs;
  }
  codriveDelivery(reports: CodexReports, o: Partial<CodexDeliveryDeps> = {}): CodexCodriveDelivery {
    const w = this.d.codrive!;
    return new CodexCodriveDelivery({
      threadId: this.d.binding.nativeSessionId,
      recordPath: () => this.rollout(),
      holder: () => w.findHolder(),
      isMeasured: (h) => w.isMeasured(h),
      ...(w.server ? { server: w.server } : {}),
      queue: (_t, text) => this.queueText(text),
      ...(w.withdraw ? { withdraw: w.withdraw } : {}),
      reports,
      ...(this.d.sleep ? { sleep: this.d.sleep } : {}),
      ...(w.bounds ? { bounds: w.bounds } : {}),
      ...o,
    });
  }

  private records(from = 0): RolloutRecord[] {
    const f = this.rollout();
    return f ? (readRecordsFrom(f, from) as unknown as RolloutRecord[]) : [];
  }

  modelInfo(): { provider?: string; model?: string } | undefined {
    return threadModel(this.records());
  }

  async isIdle(): Promise<boolean> {
    return codexIdle(this.records());
  }
  tailOffset(): number {
    const f = this.rollout();
    try {
      return f ? fs.statSync(f).size : 0;
    } catch {
      return 0;
    }
  }

  async inject(text: string): Promise<void> {
    if (!this.d.liveEnabled) throw new Error("codex live delivery is disabled");
    await this.queueText(text);
  }

  async queueText(text: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const c = spawn(
        this.d.codexBin ?? "codex",
        ["queue", "--thread", this.d.binding.nativeSessionId, "--message", text],
        {
          stdio: ["ignore", "ignore", "pipe"],
          ...(this.d.codexHome ? { env: { ...process.env, CODEX_HOME: this.d.codexHome } } : {}),
        },
      );
      let err = "";
      c.stderr.on("data", (b: Buffer) => (err += b.toString()));
      c.once("error", reject);
      c.once("close", (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`codex queue exited ${code}: ${err.slice(-200)}`)),
      );
    });
  }

  peekTurn(nonce: string, fromOffset = 0): TurnSnapshot {
    return extractCodexTurn(this.records(fromOffset), nonce);
  }
  async awaitTurn(nonce: string, w: TurnWait = {}): Promise<TurnResult> {
    const awake = stopwatchForPoll(this.d.pollMs ?? 500);
    for (;;) {
      if (w.signal?.aborted) return { status: "aborted" };
      const s = this.peekTurn(nonce, w.fromOffset);
      if (s.seen && s.complete)
        return s.text ? { status: "reply", text: s.text } : { status: "no_reply" };
      const age = awake.elapsed();
      if (!s.seen && age > (w.nonceTimeoutMs ?? 20_000)) return { status: "not_seen" };
      if (s.seen && age > (w.turnTimeoutMs ?? 30 * 60_000)) return { status: "timeout" };
      await (this.d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(this.d.pollMs ?? 500);
    }
  }
  readPermissionMode(): string | undefined {
    return undefined;
  }
  effectiveInbound(): undefined {
    return undefined;
  }
  versionVerified(version: string | undefined): boolean {
    return version === "0.160.0" || version === "0.167.1";
  }
  async resumeClosed(req: ResumeRequest): Promise<ResumeResult> {
    if (!this.capabilities().resume || !this.d.resumeRunner)
      return { outcome: "unsupported", error: "no resume runner" };
    return this.d.resumeRunner(req);
  }
}

export type { TurnWait };
