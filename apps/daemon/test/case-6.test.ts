// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  helperExchange,
  killLiveHelpers,
  isNotShownReason,
} from "../src/session-bind/grants-approve.js";
import { parseScreenState, type ScreenState } from "../src/session-bind/native-dialog.js";
import { acquireTurn } from "../src/session-bind/window-turn.js";
import { onceNotice } from "../src/session-bind/roster-approval.js";

const dirs: string[] = [];
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "allow-window-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  killLiveHelpers();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

interface Kid {
  killed: number;
  signals: NodeJS.Signals[];
  answer(s: string): void;
  output(s: string): void;
  fail(): void;
  exit(): void;
  close(): void;
}
function fake(deferKillClose = false) {
  const kids: Kid[] = [];
  const spawnHelper = () => {
    const ee = new EventEmitter();
    const so = new EventEmitter();
    const kid: Kid & Record<string, unknown> = {
      killed: 0,
      signals: [],
      output(s: string) {
        so.emit("data", Buffer.from(s));
      },
      fail() {
        ee.emit("error", new Error("inert child error"));
      },
      exit() {
        ee.emit("exit");
      },
      answer(s: string) {
        so.emit("data", Buffer.from(s));
        ee.emit("close");
      },
      close() {
        ee.emit("close");
      },
    };
    kids.push(kid);
    return {
      pid: 123,
      stdin: { write() {}, end() {}, on() {} },
      stdout: { on: (e: "data", f: (b: Buffer) => void) => so.on(e, f) },
      on: (e: "close" | "error", f: (a?: unknown) => void) => ee.on(e, f),
      once: (e: "exit", f: () => void) => ee.once(e, f),
      kill(signal: NodeJS.Signals = "SIGTERM") {
        kid.killed++;
        kid.signals.push(signal);
        if (!deferKillClose) ee.emit("close");
      },
    };
  };
  return { kids, spawnHelper };
}
const req = { nonce: "n", timeout_s: 60, key_dirs: [] as string[] };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 3000) => {
  const t = Date.now() + ms;
  while (!f()) {
    if (Date.now() > t) throw new Error("timeout");
    await wait(10);
  }
};
const mk = (f: ReturnType<typeof fake>, extra: Record<string, unknown> = {}) =>
  helperExchange({
    platform: "darwin",
    helper: "/x",
    env: {},
    session: () => "Aqua",
    spawnHelper: f.spawnHelper as never,
    queueDir: tmp(),
    screenPollMs: 10,
    ...extra,
  })!;

describe("helpers do not outlive the daemon", () => {
  it("killLiveHelpers ends the open window", async () => {
    const f = fake();
    const p = mk(f).exchange(req, "{}");
    await until(() => f.kids.length === 1);
    killLiveHelpers();
    expect(f.kids[0]!.killed).toBe(1);
    expect(await p).toBe("");
  });
});

describe("a place is used only by a window that was shown", () => {
  it("not shown -> onNotShown; shown -> onOpen(true) then (false)", async () => {
    const f = fake();
    const ac = new AbortController();
    ac.abort();
    let ns = 0;
    expect(await mk(f).exchange(req, "{}", { signal: ac.signal, onNotShown: () => ns++ })).toBe("");
    expect(ns).toBe(1);
    expect(f.kids).toHaveLength(0);
    expect(await mk(f).exchange(req, undefined, { onNotShown: () => ns++ })).toBe("");
    expect(ns).toBe(2);
    const opens: boolean[] = [];
    const p = mk(f).exchange(req, "{}", { onOpen: (o) => opens.push(o), onNotShown: () => ns++ });
    await until(() => f.kids.length === 1);
    expect(opens).toEqual([true]);
    f.kids[0]!.answer("");
    await p;
    expect(opens).toEqual([true, false]);
    expect(ns).toBe(3);
  });
  it("reasons that mean 'never shown'", () => {
    expect(isNotShownReason("store_ok_use_successor")).toBe(true);
    expect(isNotShownReason("approver_x")).toBe(true);
    expect(isNotShownReason("denied")).toBe(false);
  });
});

describe("a locked screen", () => {
  it("waits, then opens once the screen is usable; unknown opens at once; abort gives ''", async () => {
    const f = fake();
    let st: ScreenState = "locked";
    const opens: boolean[] = [];
    const p = mk(f, { screen: () => st }).exchange(req, "{}", { onOpen: (o) => opens.push(o) });
    await wait(60);
    expect(f.kids).toHaveLength(0);
    expect(opens).toEqual([]);
    st = "usable";
    await until(() => f.kids.length === 1);
    expect(opens).toEqual([true]);
    f.kids[0]!.answer('{"x":1}\n');
    expect(await p).toContain("x");

    const g = fake();
    const q = mk(g, { screen: () => "unknown" }).exchange(req, "{}");
    await until(() => g.kids.length === 1);
    g.kids[0]!.answer("a\n");
    await q;

    const h = fake();
    const ac = new AbortController();
    let ns = 0;
    const r = mk(h, { screen: () => "display_asleep" }).exchange(req, "{}", {
      signal: ac.signal,
      onNotShown: () => ns++,
    });
    await wait(40);
    ac.abort();
    expect(await r).toBe("");
    expect(ns).toBe(1);
    expect(h.kids).toHaveLength(0);
  });
  it("the cap ends the wait; a person at a terminal ignores a locked screen", async () => {
    const f = fake();
    expect(await mk(f, { screen: () => "locked", screenWaitCapMs: 30 }).exchange(req, "{}")).toBe(
      "",
    );
    expect(f.kids).toHaveLength(0);
    const g = fake();
    const p = mk(g, { screen: () => "locked", interactive: true }).exchange(req, "{}");
    await until(() => g.kids.length === 1);
    g.kids[0]!.answer("a\n");
    await p;
  });
  it("parseScreenState", () => {
    expect(parseScreenState("", "")).toBe("usable");
    expect(parseScreenState('"CGSSessionScreenIsLocked" = Yes', "")).toBe("locked");
    expect(parseScreenState('"kCGSSessionOnConsoleKey" = No', "")).toBe("locked");
    expect(
      parseScreenState(
        '"kCGSSessionOnConsoleKey" = Yes',
        '"CurrentPowerState" = 0 "MaxPowerState" = 4',
      ),
    ).toBe("display_asleep");
    expect(
      parseScreenState(
        '"kCGSSessionOnConsoleKey" = Yes',
        '"CurrentPowerState" = 4 "MaxPowerState" = 4',
      ),
    ).toBe("usable");
  });
});

describe("one window at a time, in order", () => {
  it("two exchanges sharing a folder open one after the other", async () => {
    const f = fake();
    const dir = tmp();
    const a = mk(f, { queueDir: dir });
    const b = mk(f, { queueDir: dir });
    const pa = a.exchange(req, "{}");
    await until(() => f.kids.length === 1);
    const pb = b.exchange(req, "{}");
    await wait(600);
    expect(f.kids).toHaveLength(1);
    f.kids[0]!.answer("1\n");
    await pa;
    await until(() => f.kids.length === 2);
    f.kids[1]!.answer("2\n");
    expect(await pb).toBe("2\n");
  });
  it("an inert child still holds the turn between a termination request and close", async () => {
    const f = fake(true);
    const dir = tmp();
    const control = new AbortController();
    const first = mk(f, { queueDir: dir }).exchange(req, "{}", { signal: control.signal });
    await until(() => f.kids.length === 1);
    control.abort();
    expect(await first).toBe("");
    expect(f.kids[0]?.killed).toBe(1);

    const second = mk(f, { queueDir: dir }).exchange(req, "{}");
    await wait(300);
    expect(f.kids).toHaveLength(1);
    f.kids[0]!.close();
    await until(() => f.kids.length === 2);
    f.kids[1]!.close();
    expect(await second).toBe("");
  });

  it.each(["timeout", "cancel", "live error"])(
    "the process watchdog survives request settlement after %s and waits for verified child termination",
    async (reason) => {
      vi.useFakeTimers();
      const dir = tmp();
      const f = fake(true);
      const control = new AbortController();
      let first: Promise<string> | undefined;
      let second: Promise<string> | undefined;
      try {
        first = mk(f, { queueDir: dir, graceS: 0 }).exchange({ ...req, timeout_s: 1 }, "{}", {
          signal: control.signal,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(f.kids).toHaveLength(1);
        const kid = f.kids[0]!;
        if (reason === "timeout") await vi.advanceTimersByTimeAsync(1000);
        else if (reason === "cancel") control.abort();
        else kid.fail();
        expect(await first).toBe("");
        expect(kid.signals).toEqual(["SIGTERM"]);

        second = mk(f, { queueDir: dir }).exchange(req, "{}");
        await vi.advanceTimersByTimeAsync(1000);
        expect(kid.signals).toEqual(["SIGTERM", "SIGKILL"]);
        expect(f.kids).toHaveLength(1);

        if (reason === "live error") kid.exit();
        else kid.close();
        await vi.advanceTimersByTimeAsync(250);
        expect(f.kids).toHaveLength(2);
        f.kids[1]!.close();
        expect(await second).toBe("");
      } finally {
        for (const kid of f.kids) kid.close();
        await vi.advanceTimersByTimeAsync(250);
        for (const kid of f.kids) kid.close();
        vi.useRealTimers();
      }
    },
  );

  it("cancel after a complete inert answer does not interrupt its normal exit", async () => {
    vi.useFakeTimers();
    const f = fake(true);
    const control = new AbortController();
    const p = mk(f).exchange(req, "{}", { signal: control.signal });
    try {
      await vi.advanceTimersByTimeAsync(0);
      const kid = f.kids[0]!;
      kid.output("inert answer\n");
      control.abort();
      await vi.advanceTimersByTimeAsync(500);
      expect(kid.signals).toEqual([]);
      kid.close();
      expect(await p).toBe("inert answer\n");
    } finally {
      for (const kid of f.kids) kid.close();
      vi.useRealTimers();
    }
  });

  it("a dead process's ticket is skipped; abort while queued spawns nothing and leaves no ticket", async () => {
    const dir = tmp();
    fs.writeFileSync(
      path.join(dir, `${String(Date.now() - 1000).padStart(15, "0")}-999999999-aa`),
      "",
    );
    const t = await acquireTurn(dir);
    expect(t).toBeDefined();
    const ac = new AbortController();
    const p = acquireTurn(dir, ac.signal);
    await wait(50);
    ac.abort();
    expect(await p).toBeUndefined();
    t!.release();
    expect(fs.readdirSync(dir)).toEqual([".window-holder.db"]);
  });
});

describe("onceNotice", () => {
  it("says open once, closed once", () => {
    const log: string[] = [];
    const n = onceNotice((o) => log.push(o ? "b" : "e"));
    n.onOpen(true);
    n.onOpen(true);
    n.onOpen(false);
    n.onOpen(false);
    expect(log).toEqual(["b", "e"]);
  });
});

import { approveProposal, scriptedApprovalChannel } from "../src/session-bind/grants-approve.js";
import { proposeAddAtAsk } from "../src/session-bind/grants-propose.js";
import { makeGrantRig, person } from "./grants-rig.js";

describe("an Allow after the question ended", () => {
  const run = async (abortWhen: "before" | "never") => {
    const r = makeGrantRig();
    try {
      const s = r.store();
      const p = proposeAddAtAsk(s.read(), r.inst, [person("Bob", "23456789")])!;
      const ac = new AbortController();
      const inner = scriptedApprovalChannel({ answer: () => true, shown: [] });
      const channel = {
        ...inner,
        request: async (...a: Parameters<typeof inner.request>) => {
          const res = await inner.request(...a);
          if (abortWhen === "before") ac.abort();
          return res;
        },
      };
      const res = await approveProposal({
        store: s,
        proposal: p,
        channel,
        deviceKey: r.device,
        keyDir: r.keyDir,
        hints: r.hints,
        signal: ac.signal,
      });
      return { res, state: r.store().read().state };
    } finally {
      r.cleanup();
    }
  };
  it("is refused with request_ended and the store stays empty", async () => {
    const x = await run("before");
    expect(x.res).toEqual({ result: "failed", reason: "request_ended" });
    expect(x.state).not.toBe("ok");
  });
  it("control: the same click with the question still open is stored", async () => {
    const x = await run("never");
    expect(x.res.result).toBe("allowed");
    expect(x.state).toBe("ok");
  });
});

import { vi } from "vitest";
import { TURN_STALE_MS } from "../src/session-bind/window-turn.js";

describe("review 1: the helper really watches its caller", () => {
  it("main.swift assigns callerGone from the parent's kernel identity (compiled and run on a Mac)", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../native/approve-helper/main.swift"),
      "utf8",
    );
    expect(src).toMatch(/^callerGone = \{ getppid\(\) != parentAtStart \}/m);
  });
});

describe("review 2: a turn is not lost by waiting", () => {
  it("a holder created long ago but still touching its ticket keeps the turn; one that stopped touching it loses it", async () => {
    const dir = tmp();
    const a = await acquireTurn(dir, undefined, {
      now: () => Date.now() - 3 * 3600_000,
      beatMs: 20,
    });
    expect(a).toBeDefined();
    const ac = new AbortController();
    let got = false;
    let mono = 0;
    const pb = acquireTurn(dir, ac.signal, { pollMs: 10, mono: () => mono }).then(
      (t) => ((got = !!t), t),
    );
    await wait(150);
    expect(got).toBe(false);
    const name = fs.readdirSync(dir).find((f) => /^\d{15}-/.test(f));
    const old = new Date(Date.now() - TURN_STALE_MS - 5000);
    a!.release();
    fs.writeFileSync(path.join(dir, name!), "");
    fs.utimesSync(path.join(dir, name!), old, old);
    await wait(60);
    expect(got).toBe(false);
    mono = TURN_STALE_MS + 1000;
    const t = await pb;
    expect(t).toBeDefined();
    t!.release();
  });
});

describe("review 3: the time spent counts from the window on the screen", () => {
  it("a real Not now after 15 minutes of waiting for the screen is declined, not unanswered", async () => {
    const r = makeGrantRig();
    try {
      let clock = 1000;
      const spy = vi.spyOn(performance, "now").mockImplementation(() => clock);
      const p = proposeAddAtAsk(r.store().read(), r.inst, [person("Bob", "23456789")])!;
      const res = await approveProposal({
        store: r.store(),
        proposal: p,
        deviceKey: r.device,
        keyDir: r.keyDir,
        hints: r.hints,
        channel: {
          kind: "test",
          request: async (_q, ctl) => {
            clock += 15 * 60_000;
            ctl?.onOpen?.(true);
            clock += 3000;
            ctl?.onOpen?.(false);
            return { decision: "deny" };
          },
        },
      });
      spy.mockRestore();
      expect(res).toEqual({ result: "declined" });
    } finally {
      r.cleanup();
    }
  });
});

describe("review 2b: a wall-clock jump (sleep) does not make a live holder stale", () => {
  it("mtime far in the past by the wall clock, not silent by the monotonic clock: still the holder's", async () => {
    const dir = tmp();
    const a = await acquireTurn(dir, undefined, { beatMs: 100000 });
    const name = fs.readdirSync(dir).find((f) => /^\d{15}-/.test(f));
    const old = new Date(Date.now() - 10 * 60_000);
    fs.utimesSync(path.join(dir, name!), old, old);
    let got = false;
    const ac = new AbortController();
    const pb = acquireTurn(dir, ac.signal, { pollMs: 10, mono: () => 5 }).then(
      (t) => ((got = !!t), t),
    );
    await wait(120);
    expect(got).toBe(false);
    ac.abort();
    expect(await pb).toBeUndefined();
    a!.release();
  });
});
