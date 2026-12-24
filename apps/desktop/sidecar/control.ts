// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { z } from "zod";
import { aiShareName, bindingPasteSentence } from "@baoboo/protocol";

export type AgentState = "online" | "connecting" | "offline" | "paused";

export type EndedWhy = "removed" | "account_deleted";

export interface AgentLite {
  handle: string;
  actor_id: string;
  device_id: string;
  driver: string;
  owner?: { actor_id: string };
  desired?: "running" | "stopped" | "away";
}

export interface EngineLike {
  realtime: { state: string; on(ev: "state", fn: (s: string) => void): unknown };
}

export interface RunLike {
  engines: EngineLike[];
  stop(): void;
  agentState?(deviceId: string):
    | {
        state: AgentState;
        held_by?: string;
        held_old?: true;
        window_open?: "roster" | "approval";
        update_needed?: "client_too_old" | "upgrade_required";
        finishing?: "stop" | "restart" | "pause" | "remove";
        ended?: EndedWhy;
      }
    | undefined;
  onChange?(fn: () => void): void;
  refused?(): string | undefined;
  refusedByOtherCopy?(): boolean;
  startFailed?(): boolean;
  reload?(): Promise<void>;
}

export interface PairResultLite {
  handle: string;
  actorId: string;
  deviceId: string;
  fingerprint: string;
}

export interface ToolsResultLite {
  app: string;
  ok: boolean;
  changed?: boolean;
  message: string;
  reason?: "install" | "settings";
}

export interface ControlDeps {
  version: string;
  home: string;
  loadConfig(): { server: string; agents: AgentLite[] };
  ownerPin?(a: AgentLite): string | undefined;
  startRun(): RunLike;
  pair(o: {
    token: string;
    name?: string;
    out: (line: string) => void;
    expectOwner: string;
  }): Promise<PairResultLite>;
  pairOwner?(r: PairResultLite): Promise<string | undefined>;
  forgetAgent?(r: PairResultLite): void | Promise<void>;
  stopBackground?(): Promise<{ stopped: boolean; asked: boolean; service: string }>;
  replaceOlder?(): Promise<ReplaceOlderResult>;
  autoSwitchedVersion?(): string | undefined;
  markAutoSwitched?(version: string): void;
  updateNotice?(): UpdateNotice | null;
  ackUpdateNotice?(seq: number): void;
  setAway?(deviceIds: string[], away: boolean): void;
  removeAgent?(a: AgentLite): Promise<{ clean: boolean }>;
  readPaused(): boolean;
  writePaused(paused: boolean): void;
  formatId(handle: string): string;
  registerTools?(handle: string): { found: string[]; results: ToolsResultLite[] };
  unregisterTools?(): ToolsResultLite[];
  shareName?(handle: string): Promise<string | undefined>;
  lockHolder?(agent: AgentLite): { role: string; pid: number } | undefined;
  holderLabel?(role: string, pid: number): string;
}

export interface ReplaceOlderResult {
  result: "switched" | "nothing" | "not_stopped" | "failed";
  message?: string;
}
export interface UpdateNotice {
  version: string;
  changed: string[];
  failed: string[];
  seq: number;
}

export interface AgentStatus {
  id: string;
  actor_id: string;
  device_id: string;
  driver: string;
  state: AgentState;
  held_by?: string;
  held_old?: true;
  window_open?: "roster" | "approval";
  update_needed?: "client_too_old" | "upgrade_required";
  finishing?: "stop" | "restart" | "pause" | "remove";
  ended?: EndedWhy;
}

export function finishingOf(
  agents: Array<{ finishing?: string }>,
): "pause" | "restart" | undefined {
  const f = agents.map((a) => a.finishing);
  if (f.includes("pause")) return "pause";
  return f.includes("restart") ? "restart" : undefined;
}

export interface DaemonStatus {
  version: string;
  state: "online" | "offline" | "paused" | "unpaired";
  paused: boolean;
  server: string;
  agents: AgentStatus[];
  finishing?: "pause" | "restart";
  background_refused?: string;
  background_refused_other_copy?: true;
  background_start_failed?: true;
  older_program?: true;
  others_running?: true;
  others_ended?: true;
  update_notice?: UpdateNotice;
}

export type Request = { id: number; cmd: string; args?: unknown };
export type Response =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: { code: string; message: string } };
export type EventMsg = { event: string; data: unknown };

const PairArgs = z
  .object({
    token: z.string().trim().min(1).max(512),
    name: z.string().trim().min(1).max(64).optional(),
    expect_owner: z.string().uuid(),
  })
  .strict();
const ToolsArgs = z
  .object({ agent_id: z.string().min(1).max(64).optional() })
  .strict()
  .nullish();
const NoArgs = z.object({}).strict().nullish();

const PageArgs = z
  .object({
    owner: z.string().uuid().nullable(),
    left: z.literal(true).optional(),
  })
  .strict();
const ViewArgs = PageArgs.nullish();
const ViewToolsArgs = z
  .object({ agent_id: z.string().min(1).max(64).optional(), owner: z.string().uuid().nullable() })
  .strict();
export type Viewer = { owner: string | null; left?: true } | undefined;
const viewerOf = (a: object | null | undefined): Viewer =>
  a && "owner" in a && (typeof a.owner === "string" || a.owner === null)
    ? { owner: a.owner, ...("left" in a && a.left === true ? { left: true as const } : {}) }
    : undefined;

export function visibleTo(a: AgentLite, v: Viewer, pin?: string): boolean {
  if (!v) return true;
  const owner = a.owner ? a.owner.actor_id : pin;
  return !!v.owner && !!owner && owner.toLowerCase() === v.owner.toLowerCase();
}

const NOT_YOURS =
  "Some AIs on this computer belong to another account. Sign in as that account to change them.";

const NOT_ALL =
  "Some files of these AIs couldn't be erased yet. Baoboo tries again the next time it starts.";

const HELD =
  "One of these AIs runs in a Terminal window on this computer. Close that window to stop it.";

export class ControlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class Controller {
  private run: RunLike | undefined;
  private runError: string | undefined;
  private shownNoticeSeq: number | undefined;
  private pairing = false;
  private pairCancelled = false;
  now: () => number = Date.now;

  constructor(
    private readonly d: ControlDeps,
    private readonly emit: (e: EventMsg) => void = () => undefined,
  ) {}

  start(): void {
    if (!this.d.readPaused()) this.startRun();
  }

  stop(): void {
    this.stopRun();
  }

  status(viewer?: Viewer): DaemonStatus {
    const cfg = this.d.loadConfig();
    const paused = this.d.readPaused();
    const engines = this.run?.engines ?? [];
    const sameLength = engines.length === cfg.agents.length;
    const shown = cfg.agents.flatMap((a, i) => (this.sees(a, viewer) ? [{ a, i }] : []));
    const agents = shown.map(({ a, i }): AgentStatus => {
      let state: AgentState = "offline";
      const bg = this.run?.agentState?.(a.device_id);
      if (paused) state = "paused";
      else if (bg) state = bg.state;
      else if (sameLength) {
        const s = engines[i]?.realtime.state;
        state =
          s === "online" ? "online" : s === "idle" || s === "stopped" ? "offline" : "connecting";
      } else if (this.run?.agentState) state = "connecting";
      const h = bg ? undefined : this.run?.agentState ? undefined : this.d.lockHolder?.(a);
      const other: { role: string; pid: number } | undefined =
        h && h.pid !== process.pid ? h : undefined;
      const heldBy = bg?.held_by;
      return {
        id: this.d.formatId(a.handle),
        actor_id: a.actor_id,
        device_id: a.device_id,
        driver: a.driver,
        state,
        ...(heldBy
          ? { held_by: heldBy }
          : other
            ? { held_by: this.d.holderLabel?.(other.role, other.pid) ?? `process ${other.pid}` }
            : {}),
        ...(bg?.held_old ? { held_old: true as const } : {}),
        ...(bg?.window_open ? { window_open: bg.window_open } : {}),
        ...(bg?.update_needed ? { update_needed: bg.update_needed } : {}),
        ...(bg?.finishing ? { finishing: bg.finishing } : {}),
        ...(bg?.ended ? { ended: bg.ended } : {}),
      };
    });
    const refused = this.run?.refused?.();
    const olderProgram = !paused && agents.some((a) => a.held_old);
    if (olderProgram) this.maybeAutoSwitch();
    const finishing = finishingOf(agents);
    const notice = this.d.updateNotice?.() ?? null;
    if (notice) this.shownNoticeSeq = notice.seq;
    const online =
      !paused &&
      ((!viewer && engines.some((e) => e.realtime.state === "online")) ||
        agents.some((a) => a.state === "online"));
    return {
      version: this.d.version,
      state: agents.length === 0 ? "unpaired" : paused ? "paused" : online ? "online" : "offline",
      paused,
      server: cfg.server,
      agents,
      ...(refused ? { background_refused: refused } : {}),
      ...(refused && this.run?.refusedByOtherCopy?.()
        ? { background_refused_other_copy: true as const }
        : {}),
      ...(!refused && !paused && this.run?.startFailed?.()
        ? { background_start_failed: true as const }
        : {}),
      ...(olderProgram ? { older_program: true as const } : {}),
      ...(finishing ? { finishing } : {}),
      ...(viewer && this.others(viewer).some((a) => this.runsHere(a, paused))
        ? { others_running: true as const }
        : {}),
      ...(viewer && this.others(viewer).some((a) => this.endedHere(a))
        ? { others_ended: true as const }
        : {}),
      ...(notice ? { update_notice: notice } : {}),
    };
  }

  private switching: Promise<ReplaceOlderResult> | undefined;

  private maybeAutoSwitch(): void {
    if (!this.d.replaceOlder || !this.d.markAutoSwitched || this.switching) return;
    if (this.d.autoSwitchedVersion?.() === this.d.version) return;
    this.d.markAutoSwitched(this.d.version);
    void this.replaceOlder().catch(() => undefined);
  }

  replaceOlder(): Promise<ReplaceOlderResult> {
    if (!this.d.replaceOlder) throw new ControlError("unsupported", "not available here");
    this.switching ??= (async () => {
      this.stopRun();
      try {
        return await this.d.replaceOlder!();
      } finally {
        this.switching = undefined;
        if (!this.d.readPaused()) this.startRun();
        this.changed();
      }
    })();
    return this.switching;
  }

  async handle(req: Request): Promise<Response> {
    try {
      return { id: req.id, ok: true, data: await this.dispatch(req.cmd, req.args) };
    } catch (e) {
      if (e instanceof ControlError)
        return { id: req.id, ok: false, error: { code: e.code, message: e.message } };
      if (e instanceof z.ZodError)
        return {
          id: req.id,
          ok: false,
          error: { code: "invalid_args", message: "invalid arguments" },
        };
      const message = e instanceof Error ? e.message : String(e);
      return { id: req.id, ok: false, error: { code: "failed", message } };
    }
  }

  private async dispatch(cmd: string, args: unknown): Promise<unknown> {
    switch (cmd) {
      case "status": {
        const v = viewerOf(ViewArgs.parse(args));
        this.ownerIsBack(v);
        return this.status(v);
      }
      case "stop_others": {
        const v = viewerOf(PageArgs.parse(args));
        const others = this.others(v).filter((a) => !this.endedHere(a));
        if (!this.d.setAway) throw new ControlError("unsupported", "not available here");
        this.d.setAway(
          others.map((a) => a.device_id),
          true,
        );
        void this.run?.reload?.();
        this.changed();
        if (others.some((a) => this.heldInTerminal(a))) throw new ControlError("held", HELD);
        return this.status(v);
      }
      case "remove_ended": {
        const v = viewerOf(PageArgs.parse(args));
        const remove = this.d.removeAgent;
        if (!remove) throw new ControlError("unsupported", "not available here");
        let clean = true;
        let failed: unknown;
        for (const a of this.d.loadConfig().agents.filter((x) => this.endedHere(x)))
          try {
            clean = (await remove(a)).clean && clean;
          } catch (e) {
            failed ??= e;
          }
        void this.run?.reload?.();
        this.changed();
        if (failed) throw failed;
        if (!clean) throw new ControlError("not_all", NOT_ALL);
        return this.status(v);
      }
      case "list_agents":
        return this.status(viewerOf(ViewArgs.parse(args))).agents;
      case "pause": {
        const v = this.ownsAll(viewerOf(ViewArgs.parse(args)));
        this.d.writePaused(true);
        void this.run?.reload?.();
        this.stopRun();
        this.changed();
        return this.status(v);
      }
      case "stop_background": {
        this.ownsAll(viewerOf(ViewArgs.parse(args)));
        this.stopRun();
        const r = this.d.stopBackground
          ? await this.d.stopBackground()
          : { stopped: false, asked: false, service: "none" };
        if (!r.stopped && !r.asked && !this.d.readPaused()) this.startRun();
        this.changed();
        return r;
      }
      case "replace_older":
        this.ownsAll(viewerOf(ViewArgs.parse(args)));
        return this.replaceOlder();
      case "ack_update":
        ViewArgs.parse(args);
        if (this.shownNoticeSeq !== undefined) this.d.ackUpdateNotice?.(this.shownNoticeSeq);
        this.shownNoticeSeq = undefined;
        this.changed();
        return {};
      case "resume": {
        const v = this.ownsAll(viewerOf(ViewArgs.parse(args)));
        this.d.writePaused(false);
        this.startRun();
        this.changed();
        return this.status(v);
      }
      case "pair":
        return this.pair(PairArgs.parse(args));
      case "pair_cancel":
        NoArgs.parse(args);
        if (this.pairing) this.pairCancelled = true;
        return { cancelled: this.pairing };
      case "connect_tools": {
        const a =
          args && typeof args === "object" && "owner" in args
            ? ViewToolsArgs.parse(args)
            : ToolsArgs.parse(args);
        const v = viewerOf(a);
        const mine = this.d.loadConfig().agents.filter((x) => this.sees(x, v));
        const agent = a?.agent_id
          ? mine.find((x) => x.actor_id.toLowerCase() === a.agent_id!.toLowerCase())
          : mine[0];
        if (!agent) throw new ControlError("not_paired", "no AI is connected on this computer yet");
        if (!this.d.registerTools) throw new ControlError("unsupported", "not available here");
        const r = this.d.registerTools(agent.handle);
        return {
          found: r.found,
          results: r.results,
          sentence: bindingPasteSentence(
            aiShareName(await this.d.shareName?.(agent.handle), agent.handle),
          ),
        };
      }
      case "disconnect_tools": {
        this.ownsAll(viewerOf(ViewArgs.parse(args)));
        if (!this.d.unregisterTools) throw new ControlError("unsupported", "not available here");
        return { results: this.d.unregisterTools() };
      }
      default:
        throw new ControlError("unknown_command", `unknown command: ${cmd}`);
    }
  }

  private others(v: Viewer): AgentLite[] {
    return this.d.loadConfig().agents.filter((a) => !v || v.left || !this.sees(a, v));
  }

  private heldInTerminal(a: AgentLite): boolean {
    return this.d.lockHolder?.(a)?.role === "run";
  }

  private endedHere(a: AgentLite): boolean {
    return this.run?.agentState?.(a.device_id)?.ended !== undefined;
  }

  private runsHere(a: AgentLite, paused: boolean): boolean {
    if (this.endedHere(a)) return false;
    return (!paused && a.desired !== "stopped" && a.desired !== "away") || this.heldInTerminal(a);
  }

  private ownerIsBack(v: Viewer): void {
    if (!v?.owner || v.left) return;
    const back = this.d
      .loadConfig()
      .agents.filter((a) => a.desired === "away" && this.sees(a, v))
      .map((a) => a.device_id);
    if (back.length === 0) return;
    try {
      this.d.setAway?.(back, false);
      void this.run?.reload?.();
    } catch {
    }
  }

  private sees(a: AgentLite, v: Viewer): boolean {
    if (!v || a.owner) return visibleTo(a, v);
    let pin: string | undefined;
    try {
      pin = this.d.ownerPin?.(a);
    } catch {
      pin = undefined;
    }
    return visibleTo(a, v, pin);
  }

  private ownsAll(v: Viewer): Viewer {
    if (v && !this.d.loadConfig().agents.every((a) => this.sees(a, v)))
      throw new ControlError("not_yours", NOT_YOURS);
    return v;
  }

  private async pair(a: z.infer<typeof PairArgs>): Promise<unknown> {
    if (this.pairing) throw new ControlError("busy", "a connection is already in progress");
    if (!this.d.pairOwner || !this.d.forgetAgent)
      throw new ControlError("unsupported", "not available here");
    const ownerNotConfirmed =
      "Baoboo couldn't confirm this AI belongs to your account. Check which account you're signed in to, then try again.";
    this.pairing = true;
    this.pairCancelled = false;
    try {
      let res: PairResultLite;
      try {
        res = await this.d.pair({
          token: a.token,
          name: a.name,
          out: (line) => this.emit({ event: "pair_progress", data: { line } }),
          expectOwner: a.expect_owner.toLowerCase(),
        });
      } catch (e) {
        if ((e as { code?: string }).code === "not_your_ai")
          throw new ControlError("not_your_ai", ownerNotConfirmed);
        throw e;
      }
      let owner: string | undefined;
      try {
        owner = this.pairCancelled ? undefined : await this.d.pairOwner(res);
      } catch {
        owner = undefined;
      }
      if (this.pairCancelled || owner?.toLowerCase() !== a.expect_owner.toLowerCase()) {
        let undoNote = "";
        try {
          await this.d.forgetAgent(res);
        } catch (e) {
          undoNote = ` ${e instanceof Error ? e.message : String(e)}`;
        }
        if (this.pairCancelled)
          throw new ControlError(
            "cancelled",
            `Your sign-in changed, so Baoboo stopped connecting this computer. Nothing was added. Sign in and choose Connect this computer again.${undoNote}`,
          );
        throw new ControlError("not_your_ai", `${ownerNotConfirmed}${undoNote}`);
      }
      this.stopRun();
      if (!this.d.readPaused()) this.startRun();
      this.changed();
      return { handle: this.d.formatId(res.handle), fingerprint: res.fingerprint };
    } finally {
      this.pairing = false;
      this.pairCancelled = false;
    }
  }

  private startRun(): void {
    this.stopRun();
    try {
      this.run = this.d.startRun();
      this.runError = undefined;
      this.run.onChange?.(() => this.changed());
      void this.run.reload?.();
      for (const e of this.run.engines) e.realtime.on("state", () => this.changed());
    } catch (e) {
      this.runError = e instanceof Error ? e.message : String(e);
    }
  }

  private stopRun(): void {
    this.run?.stop();
    this.run = undefined;
  }

  get lastRunError(): string | undefined {
    return this.runError;
  }

  private changed(): void {
    this.emit({ event: "status", data: this.status() });
  }
}

export function parseRequest(line: string): Request | undefined {
  try {
    const v = z
      .object({
        id: z.number().int().nonnegative(),
        cmd: z.string().max(64),
        args: z.unknown().optional(),
      })
      .parse(JSON.parse(line));
    return v as Request;
  } catch {
    return undefined;
  }
}
