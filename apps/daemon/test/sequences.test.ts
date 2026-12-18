// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { BUILTIN_HOST_RULES } from "../src/session-bind/host-rules.js";
import { describe, expect, it } from "vitest";
import { nonEmpty } from "./every.js";
import { AckTracker, decideLane, type DeliveryContext } from "../src/session-bind/lanes.js";
import type { Activity, Presence } from "../src/session-bind/presence.js";
import type { TranscriptRecord } from "../src/session-bind/transcript.js";
import { scanTurn, type AcceptOpts } from "../src/session-bind/turns.js";

const SIM_W: AcceptOpts = { lane: "live", writerPid: 1, rules: BUILTIN_HOST_RULES };

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TICK_MS = 5_000;
const WRAP = (m: string): string =>
  `Another Claude session sent a message:\n${m}\n\nThis came from another Claude session.`;

class SimHost {
  recs: TranscriptRecord[] = [];
  activity: Activity = "idle";
  turnOpen = false;
  private folds: string[] = [];
  private nextTurn: string[] = [];
  private held: string[] = [];
  private n = 0;
  unreadable = false;
  cleared = false;
  constructor(
    private readonly r: () => number,
    private readonly bypass: boolean,
    private readonly clock: () => number,
  ) {}
  private ts(): string {
    return new Date(1794630000000 + this.clock() + this.n).toISOString();
  }
  private prevUuid: string | null = null;
  private push(rec: TranscriptRecord): void {
    this.n++;
    this.recs.push({
      uuid: `u${this.n}`,
      parentUuid: this.prevUuid,
      isSidechain: false,
      timestamp: this.ts(),
      sessionId: "SRC",
      version: "2.1.325",
      cwd: "/WORKDIR",
      entrypoint: "cli",
      ...(rec.type === "assistant" ? { requestId: "req_1" } : {}),
      ...rec,
    });
    this.prevUuid = `u${this.n}`;
  }
  private queue(op: string, text?: string): void {
    this.recs.push({
      type: "queue-operation",
      operation: op,
      sessionId: "SRC",
      timestamp: this.ts(),
      ...(text ? { content: text } : {}),
    });
  }
  private user(body: string): void {
    this.push({
      type: "user",
      isMeta: true,
      origin: { kind: "peer", from: "unknown", verifiedPeerPid: 1 },
      entrypoint: "cli",
      message: { role: "user", content: WRAP(body) },
    });
  }
  private startTurn(inputs: string[]): void {
    for (const t of inputs) {
      this.queue("dequeue");
      this.user(t);
    }
    this.turnOpen = true;
    this.activity = "busy";
  }
  write(text: string, child: boolean): void {
    if (this.cleared) return;
    if (this.bypass && !child) {
      this.held.push(text);
      this.activity = "waiting";
      this.push({
        type: "system",
        subtype: "informational",
        content: `Held peer message \u2014 from an unidentified session [verified pid 1]; preview: \u00ab${text}\u00bb \u2014 not delivered to Claude (1 held).`,
      });
      return;
    }
    this.queue("enqueue", text);
    if (this.held.length)
      this.nextTurn.push(text);
    else if (!this.turnOpen) this.startTurn([text]);
    else if (this.r() < 0.5) this.folds.push(text);
    else this.nextTurn.push(text);
  }
  step(): void {
    if (!this.turnOpen) return;
    if (this.r() < 0.55) {
      const id = `toolu_${this.n}`;
      this.push({
        type: "assistant",
        message: {
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id, name: "Bash", input: {} }],
        },
      });
      for (const f of this.folds.splice(0)) {
        this.queue("remove", f);
        this.push({
          type: "attachment",
          attachment: {
            type: "queued_command",
            prompt: f,
            commandMode: "prompt",
            origin: { kind: "peer", from: "unknown", verifiedPeerPid: 1 },
          },
        });
      }
      this.push({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
        },
      });
      return;
    }
    this.push({
      type: "assistant",
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "thinking", thinking: "" }],
      },
    });
    this.push({
      type: "assistant",
      message: {
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "OK" }],
      },
    });
    this.nextTurn.push(...this.folds.splice(0));
    this.push({ type: "system", subtype: "turn_duration" });
    this.turnOpen = false;
    this.activity = "idle";
    if (this.nextTurn.length) this.startTurn(this.nextTurn.splice(0));
  }
  clear(): void {
    this.cleared = true;
    this.turnOpen = false;
  }
  presence(): Presence {
    if (this.unreadable) return { state: "unavailable" };
    if (this.cleared) return { state: "closed" };
    return {
      state: "open",
      activity: this.activity,
      ...(this.activity === "waiting" ? { waitingFor: "permission prompt" } : {}),
      entry: { pid: 7, sessionId: "SRC" },
    };
  }
}

interface RunOpts {
  bypass?: boolean;
  clearAt?: number;
  burst?: boolean;
  unreadableP?: number;
  duplicateP?: number;
  ticks?: number;
}

interface Ours {
  marker: string;
  tracker?: AckTracker;
  lane?: string;
  doneAt?: number;
}

function run(seed: number, o: RunOpts) {
  const r = rng(seed);
  let now = 0;
  const host = new SimHost(r, !!o.bypass, () => now);
  const ours: Ours[] = Array.from({ length: 6 }, (_, i) => ({ marker: `BBO-${seed}-${i}-N` }));
  const ctx = (liveInFlight: boolean): DeliveryContext => ({
    host: "claude-code",
    rules: BUILTIN_HOST_RULES,
    hostVersion: "2.1.325",
    target: "source",
    liveAllowed: true,
    resumeAllowed: true,
    liveInFlight,
  });
  const ticks = o.ticks ?? 220;
  for (let tick = 0; tick < ticks; tick++) {
    now = tick * TICK_MS;
    if (o.clearAt === tick) host.clear();
    host.unreadable = r() < (o.unreadableP ?? 0);
    const p = host.presence();
    if (tick < ticks - 60 && r() < (o.burst ? 0.6 : 0.1)) {
      const k = o.burst ? 1 + Math.floor(r() * 3) : 1;
      for (let i = 0; i < k; i++) host.write(`OTHER-${tick}-${i}`, true);
    }
    if (r() < (o.duplicateP ?? 0)) {
      const sent = ours.filter((x) => x.tracker);
      if (sent.length) host.write(sent[Math.floor(r() * sent.length)]!.marker, true);
    }
    const inFlight = ours.filter((x) => x.tracker?.blocksNextLive(now));
    expect(inFlight.length, `seed ${seed}: two live deliveries in flight`).toBeLessThanOrEqual(1);
    const next = ours.find((x) => !x.tracker && !x.lane);
    if (next && tick < ticks - 60) {
      const dec = decideLane(p, ctx(inFlight.length > 0));
      if (dec.lane === "live") {
        expect(p.state === "open" && p.activity === "idle" && inFlight.length === 0).toBe(true);
        if (o.burst && r() < 0.4) host.write(`RACE-${tick}`, true);
        host.write(`${next.marker} hello`, false);
        next.tracker = new AckTracker(now, next.marker, { expect: SIM_W });
      } else if (dec.lane === "headless") {
        expect(p.state, `seed ${seed}: resumed a session that is not closed`).toBe("closed");
        next.lane = "headless";
      }
    }
    host.step();
    const pAfter = host.unreadable ? ({ state: "unavailable" } as Presence) : host.presence();
    for (const x of ours) {
      if (!x.tracker || x.doneAt !== undefined) continue;
      const before = x.tracker.snapshot();
      const scan = scanTurn(host.recs, x.marker, SIM_W);
      const s = x.tracker.observe({ at: now, presence: pAfter, scan });
      if (pAfter.state === "unavailable") expect(s.state, `seed ${seed}`).toBe(before.state);
      if (s.state === "done" && before.state !== "done") {
        x.doneAt = tick;
        expect(scan.accepted, `seed ${seed}: done without the marker`).not.toBeNull();
        expect(scan.turnEnded, `seed ${seed}: done before turn_duration`).toBe(true);
        if (pAfter.state === "closed") expect(scan.openTasks, `seed ${seed}`).toEqual([]);
        else expect(pAfter).toMatchObject({ state: "open", activity: "idle" });
        expect(s).not.toHaveProperty("forwardTextAllowed");
      }
    }
  }
  return { host, ours };
}

const SEEDS = Array.from({ length: 40 }, (_, i) => 1000 + i);

describe("message sequences (property style, 40 seeds each)", { timeout: 60_000 }, () => {
  it("plain traffic with the owner typing: every delivery ends done, one at a time", () => {
    for (const seed of SEEDS) {
      const { ours } = run(seed, {});
      for (const x of nonEmpty(ours, `seed ${seed}: our deliveries`))
        expect(x.tracker?.snapshot().state, `seed ${seed} ${x.marker}`).toBe("done");
    }
  });

  it("bursts: inputs are batched into fewer turns; deliveries still end done; never one reply per input", () => {
    let batchedSeen = false;
    let foldedSeen = false;
    let sharedSeen = false;
    for (const seed of SEEDS) {
      const { host, ours } = run(seed, { burst: true });
      for (const x of nonEmpty(ours, `seed ${seed}: our deliveries`))
        expect(x.tracker?.snapshot().state, `seed ${seed}`).toBe("done");
      const inputs = host.recs.filter(
        (r) =>
          (r.type === "user" && typeof r.message?.content === "string") || r.type === "attachment",
      ).length;
      const turns = host.recs.filter(
        (r) => r.type === "system" && r.subtype === "turn_duration",
      ).length;
      expect(turns).toBeLessThanOrEqual(inputs);
      if (turns < inputs) batchedSeen = true;
      for (const x of ours) {
        const s = scanTurn(host.recs, x.marker, SIM_W);
        if (s.accepted?.via === "queued_command") foldedSeen = true;
        if (s.inputsInTurn > 1) sharedSeen = true;
      }
    }
    expect(batchedSeen).toBe(true);
    expect(foldedSeen).toBe(true);
    expect(sharedSeen).toBe(true);
  });

  it("registry briefly unreadable: nothing fails or closes because of it; all end done", () => {
    for (const seed of SEEDS) {
      const { ours } = run(seed, { unreadableP: 0.25 });
      for (const x of nonEmpty(ours, `seed ${seed}: our deliveries`))
        expect(x.tracker?.snapshot().state, `seed ${seed}`).toBe("done");
    }
  });

  it("duplicate markers (echoes, resends): each delivery is done once, at the end of the turn of its first acceptance", () => {
    for (const seed of SEEDS) {
      const { host, ours } = run(seed, { duplicateP: 0.3 });
      for (const x of nonEmpty(ours, `seed ${seed}: our deliveries`)) {
        expect(x.tracker?.snapshot().state, `seed ${seed}`).toBe("done");
        const s = scanTurn(host.recs, x.marker, SIM_W);
        expect(s.accepted!.index).toBe(s.hits[0]!.index);
      }
    }
  });

  it("cleared mid-delivery: the in-flight one fails session_closed, later ones go headless, none is done falsely", () => {
    for (const seed of SEEDS) {
      const { ours } = run(seed, { clearAt: 2 + (seed % 6) });
      for (const x of ours) {
        const st = x.tracker?.snapshot();
        if (!x.tracker) expect(x.lane, `seed ${seed}`).toBe("headless");
        else if (st!.state !== "done")
          expect(st!.status, `seed ${seed}`).toEqual({ kind: "failed", reason: "session_closed" });
      }
      expect(
        ours.some((x) => x.lane === "headless"),
        `seed ${seed}`,
      ).toBe(true);
    }
  });

  it("bypass mode (non-child writes held): held, then held_expired at 10 minutes; the next waits meanwhile", () => {
    for (const seed of SEEDS.slice(0, 20)) {
      const { ours } = run(seed, { bypass: true, ticks: 200 });
      const first = ours[0]!.tracker!.snapshot();
      expect(first.status, `seed ${seed}`).toEqual({ kind: "failed", reason: "held_expired" });
      expect(first.holdConfirmed).toBe(true);
      expect(ours.filter((x) => x.tracker).length).toBe(1);
    }
  });

  it("reordered records: timestamps out of file order do not matter (file order and the chain rule), queue lines may move freely", () => {
    for (const seed of SEEDS) {
      const r = rng(seed * 7);
      const { host, ours } = run(seed, { burst: true });
      const reTimed = host.recs.map((x) =>
        typeof x.timestamp === "string"
          ? {
              ...x,
              timestamp: new Date(
                Date.parse(x.timestamp) + Math.round((r() - 0.5) * 800),
              ).toISOString(),
            }
          : x,
      );
      const moved = [...host.recs];
      for (let i = 1; i < moved.length; i++)
        if (moved[i]!.type === "queue-operation" && moved[i - 1]!.type !== "system")
          [moved[i - 1], moved[i]] = [moved[i]!, moved[i - 1]!];
      for (const x of nonEmpty(ours, `seed ${seed}: our deliveries`)) {
        const a = scanTurn(host.recs, x.marker, SIM_W);
        const b = scanTurn(reTimed, x.marker, SIM_W);
        const aa = { ...a, acceptedWrittenAt: undefined };
        const bb = { ...b, acceptedWrittenAt: undefined };
        expect(bb).toEqual(aa);
        const c = scanTurn(moved, x.marker, SIM_W);
        expect([c.turnEnded, c.inputsInTurn, c.accepted?.via]).toEqual([
          a.turnEnded,
          a.inputsInTurn,
          a.accepted?.via,
        ]);
      }
    }
  });
});

describe("lane decision invariants over every presence and context", () => {
  it("never live unless open + idle + nothing in flight + live allowed; never resume unless closed", () => {
    const presences: Presence[] = [
      ...(["idle", "busy", "shell", "waiting"] as const).map((a): Presence => ({
        state: "open",
        activity: a,
        entry: { pid: 1, sessionId: "s" },
      })),
      { state: "open_twice", pids: [1, 2] },
      { state: "closed" },
      { state: "unknown", why: "unrecognised_status" },
      { state: "unavailable" },
    ];
    const bools = [true, false];
    for (const p of presences)
      for (const host of ["claude-code", "claude-desktop", "codex"] as const)
        for (const liveAllowed of bools)
          for (const resumeAllowed of bools)
            for (const liveInFlight of bools)
              for (const sourcePaused of bools) {
                const dec = decideLane(p, {
                  host,
                  rules: BUILTIN_HOST_RULES,
                  hostVersion: "2.1.325",
                  target: "source",
                  liveAllowed,
                  resumeAllowed,
                  liveInFlight,
                  sourcePaused,
                });
                if (dec.lane === "live")
                  expect(
                    p.state === "open" &&
                      p.activity === "idle" &&
                      liveAllowed &&
                      !liveInFlight &&
                      !sourcePaused,
                  ).toBe(true);
                if (dec.lane === "headless")
                  expect(p.state === "closed" && resumeAllowed && !sourcePaused).toBe(true);
                if (p.state === "unavailable" && !sourcePaused) expect(dec.lane).toBe("hold");
              }
  });
});
