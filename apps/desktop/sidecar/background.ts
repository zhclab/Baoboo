// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "../../daemon/src/core/host-spawn.js";
import { appBundleOf } from "../../daemon/src/commands/app-entry.js";
import { launchAgentPlist } from "../../daemon/src/core/host-paths.js";
import fs from "node:fs";
import path from "node:path";
import type { ConnectResult, RunnerClient } from "../../daemon/src/core/runner-sock.js";
import type { AiStatus, RunnerStatus } from "../../daemon/src/core/supervisor.js";
import type { AgentState, EndedWhy, EngineLike, RunLike } from "./control.js";

export interface BackgroundDeps {
  version: string;
  connect(): Promise<ConnectResult>;
  spawnBackground(): void;
  serviceRunsThisCopy?(): boolean;
  serviceRunsOtherCopy?(): boolean;
  log?(l: string): void;
  retryMs?: number;
  refusedRetryMs?: number;
  spawnEveryMs?: number;
}

export interface AgentView {
  state: AgentState;
  held_by?: string;
  held_old?: true;
  window_open?: "roster" | "approval";
  update_needed?: "client_too_old" | "upgrade_required";
  finishing?: "stop" | "restart" | "pause" | "remove";
  ended?: EndedWhy;
}

export function viewOf(a: AiStatus): AgentView {
  const v = baseView(a);
  const w = a.window_open ? { ...v, window_open: a.window_open } : v;
  return a.finishing ? { ...w, finishing: a.finishing } : w;
}
function baseView(a: AiStatus): AgentView {
  switch (a.actual) {
    case "online":
      return { state: "online" };
    case "connecting":
      return { state: "connecting" };
    case "paused":
      return { state: "paused" };
    case "offline":
      return a.reason === "kept_elsewhere" && a.detail
        ? {
            state: "offline",
            held_by: a.detail,
            ...(a.held_old ? { held_old: true as const } : {}),
          }
        : { state: "connecting" };
    case "failed":
      return a.reason === "client_too_old" || a.reason === "upgrade_required"
        ? { state: "offline", update_needed: a.reason }
        : a.reason === "ended"
          ? { state: "offline", ended: "removed" }
          : a.reason === "account_deleted"
            ? { state: "offline", ended: "account_deleted" }
            : { state: "offline" };
    default:
      return { state: "offline" };
  }
}

export const START_TRIES = 7;

export class BackgroundClient implements RunLike {
  readonly engines: EngineLike[] = [];
  private client: RunnerClient | undefined;
  private st: RunnerStatus | undefined;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private lastSpawn = 0;
  private spawnTries = 0;
  private askedOldToStop = false;
  private lastRefusal: string | undefined;
  private readonly changeFns: Array<() => void> = [];

  constructor(private readonly d: BackgroundDeps) {
    void this.loop();
  }

  onChange(fn: () => void): void {
    this.changeFns.push(fn);
  }

  agentState(deviceId: string): AgentView | undefined {
    const a = this.st?.ais.find((x) => x.device_id === deviceId);
    return a ? viewOf(a) : undefined;
  }

  refused(): string | undefined {
    return this.client ? undefined : this.lastRefusal;
  }

  refusedByOtherCopy(): boolean {
    return this.refused() !== undefined && this.d.serviceRunsOtherCopy?.() === true;
  }

  startFailed(): boolean {
    return !this.client && this.spawnTries >= START_TRIES;
  }

  get status(): RunnerStatus | undefined {
    return this.st;
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.client?.close();
    this.client = undefined;
  }

  async reload(): Promise<void> {
    await this.client?.request("reload").catch(() => undefined);
  }

  private changed(): void {
    for (const f of this.changeFns) f();
  }

  private later(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.loop(), ms);
    this.timer.unref?.();
  }

  private async loop(): Promise<void> {
    if (this.stopped || this.client) return;
    const r = await this.d.connect();
    if (this.stopped) {
      if (r.ok) r.client.close();
      return;
    }
    if (!r.ok) {
      if (r.why === "none") {
        const now = Date.now();
        if (now - this.lastSpawn >= (this.d.spawnEveryMs ?? 10_000)) {
          this.lastSpawn = now;
          this.spawnTries++;
          this.d.log?.("starting the background program");
          try {
            this.d.spawnBackground();
          } catch (e) {
            this.d.log?.(`could not start the background program: ${(e as Error).message}`);
          }
        }
        return this.later(this.d.retryMs ?? 500);
      }
      const fresh = this.lastRefusal !== r.why;
      if (fresh) this.d.log?.(`the background program did not accept the app (${r.why})`);
      this.lastRefusal = r.why;
      if (fresh) this.changed();
      return this.later(this.d.refusedRetryMs ?? 30_000);
    }
    this.lastRefusal = undefined;
    this.spawnTries = 0;
    const c = r.client;
    this.client = c;
    c.onClose(() => {
      if (this.client !== c) return;
      this.client = undefined;
      this.st = undefined;
      this.changed();
      this.later(this.d.retryMs ?? 500);
    });
    c.on((event, data) => {
      if (event === "status") {
        this.st = data as RunnerStatus;
        this.changed();
      }
    });
    try {
      await c.request<RunnerStatus>("subscribe");
      this.st = await c.request<RunnerStatus>("reload");
      this.changed();
      if (
        this.st.version !== this.d.version &&
        this.st.started_by === "desktop" &&
        !this.askedOldToStop
      ) {
        this.askedOldToStop = true;
        this.d.log?.(`replacing the background program ${this.st.version} with ${this.d.version}`);
        await c.request("stop");
      } else if (
        this.st.version !== this.d.version &&
        this.st.started_by === "service" &&
        this.st.service &&
        !this.askedOldToStop &&
        this.d.serviceRunsThisCopy?.()
      ) {
        this.askedOldToStop = true;
        this.d.log?.(`restarting the background program ${this.st.version} as ${this.d.version}`);
        await c.request("restart");
      }
    } catch {
      c.close();
    }
  }
}

export function spawnBackgroundFrom(o: {
  node: string;
  script: string;
  home: string;
  env: NodeJS.ProcessEnv;
}): void {
  const logs = path.join(o.home, "logs");
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 });
  const fd = fs.openSync(path.join(logs, "background.log"), "a", 0o600);
  try {
    const p = spawn(o.node, [o.script, "run"], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: {
        ...o.env,
        BAOBOO_HOME: o.home,
        BAOBOO_ENTRY: o.script,
        BAOBOO_STARTED_BY: "desktop",
        BAOBOO_NO_UPDATE_CHECK: "1",
      },
    });
    p.on("error", () => undefined);
    p.unref();
  } finally {
    fs.closeSync(fd);
  }
}

export function serviceRunsThisCopy(execPath: string, plist: string = launchAgentPlist()): boolean {
  const app = appBundleOf(execPath);
  if (!app) return false;
  let text: string;
  try {
    text = fs.readFileSync(plist, "utf8");
  } catch {
    return false;
  }
  return text.includes(`<string>${app}/Contents/`);
}

export function serviceRunsOtherCopy(
  execPath: string,
  plist: string = launchAgentPlist(),
): boolean {
  if (!fs.existsSync(plist)) return false;
  return !serviceRunsThisCopy(execPath, plist);
}

export interface StopDeps {
  connect(): Promise<ConnectResult>;
  running(): boolean;
  serviceInstalled(): boolean;
  unloadService(): Promise<{ code: number; out: string }>;
  waitMs?: number;
  pollMs?: number;
}

export interface StopResult {
  stopped: boolean;
  asked: boolean;
  service: "unloaded" | "none" | "failed";
}

export async function stopBackgroundService(d: StopDeps): Promise<StopResult> {
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const first = await d.connect();
  let asked = false;
  if (first.ok) {
    try {
      await first.client.request("stop");
      asked = true;
    } catch {
    }
    first.client.close();
    const deadline = Date.now() + (d.waitMs ?? 25_000);
    while (d.running() && Date.now() < deadline) await sleep(d.pollMs ?? 250);
  }
  let service: StopResult["service"] = "none";
  if (d.serviceInstalled()) {
    const u = await d.unloadService();
    service =
      u.code === 0 ||
      u.code === 3 ||
      u.code === 113 ||
      /could not find|no such process/i.test(u.out)
        ? "unloaded"
        : "failed";
    const end = Math.min(Date.now() + (d.waitMs ?? 25_000), Date.now() + 3000);
    while (d.running() && Date.now() < end) await sleep(d.pollMs ?? 250);
  }
  return { stopped: !d.running(), asked, service };
}
