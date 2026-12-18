// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import path from "node:path";
import { readLock } from "../core/lock.js";
import { connectRunner, noSocketSentence, readNoSocket, RunnerError } from "../core/runner-sock.js";
import { waitingSentence } from "./run-drain.js";

type Out = (l: string) => void;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(
  gone: () => boolean,
  ms: number,
  say: () => void,
  firstSayMs = 15_000,
): Promise<boolean> {
  const end = Date.now() + ms;
  let next = Date.now() + firstSayMs;
  while (!gone()) {
    if (Date.now() > end) return false;
    if (Date.now() > next) {
      say();
      next = Date.now() + 15_000;
    }
    await sleep(200);
  }
  return true;
}

export type StopResult = "stopped" | "none" | "timeout" | "other_version";
export const REACH_MS = 15_000;
export const STILL_TRYING = "Baoboo is busy. Still trying to reach it…";

export async function stopBackground(
  home: string,
  o: {
    out: Out;
    waitMs?: number;
    interrupts?: Pick<NodeJS.Process, "on" | "off">;
    exit?: (code: number) => void;
    reachMs?: number;
  } = { out: () => undefined },
): Promise<StopResult> {
  const lockFile = path.join(home, "runner.lock");
  const holder = readLock(lockFile);
  let c = await connectRunner(home);
  const reachBy = Date.now() + (o.reachMs ?? REACH_MS);
  let toldTrying = false;
  while (
    !c.ok &&
    c.why === "none" &&
    holder &&
    readLock(lockFile) &&
    !readNoSocket(home) &&
    Date.now() < reachBy
  ) {
    if (!toldTrying) {
      o.out(STILL_TRYING);
      toldTrying = true;
    }
    await sleep(250);
    c = await connectRunner(home);
  }
  if (!c.ok) {
    if (c.why === "protocol") {
      o.out(
        "A different version of Baoboo runs in the background here, and this one can't stop it. Restart this computer, then try again.",
      );
      return "other_version";
    }
    if (!holder) return "none";
    if (!readLock(lockFile)) return "stopped";
    const ns = readNoSocket(home);
    if (ns) {
      o.out(noSocketSentence(ns.pid, ns.why));
      return "timeout";
    }
    o.out(
      "Baoboo is running in the background but does not answer, so it was not stopped. Try again in a moment.",
    );
    return "timeout";
  }
  let closedOnStop = false;
  try {
    await c.client.request("stop");
  } catch (e) {
    c.client.close();
    if (!(e instanceof RunnerError && e.code === "closed")) throw e;
    closedOnStop = true;
  }
  o.out(
    "Stopping Baoboo. Active answers have time to finish. Press Ctrl-C to ask Baoboo to stop sooner…",
  );
  let said = 0;
  let open = !closedOnStop;
  c.client.onClose(() => (open = false));
  const look = async (): Promise<void> => {
    if (!open) return;
    const st = await c.client
      .request<{ ais?: Array<{ working?: number }> }>("status", undefined, 2000)
      .catch(() => undefined);
    const n = (st?.ais ?? []).reduce(
      (a, x) => a + (typeof x.working === "number" ? x.working : 0),
      0,
    );
    if (n > 0 && n !== said) o.out(waitingSentence(n));
    if (st) said = n;
  };
  const looking = setInterval(() => void look(), 500);
  const interrupts = o.interrupts ?? process;
  let now = false;
  const stopNow = (): void => {
    if (now) {
      o.out("Stopped waiting. Baoboo goes on stopping in the background.");
      (o.exit ?? ((code: number) => process.exit(code)))(130);
      return;
    }
    now = true;
    o.out("Asking Baoboo to stop now. Answers still running may be cut short.");
    void c.client.request("stop_now", undefined, 2000).catch(() => undefined);
  };
  interrupts.on("SIGINT", stopNow);
  let ok: boolean;
  try {
    ok = await waitFor(
      () => readLock(lockFile) === undefined,
      o.waitMs ?? 45 * 60_000,
      () => o.out("…still waiting for Baoboo to stop."),
    );
  } finally {
    clearInterval(looking);
    interrupts.off("SIGINT", stopNow);
    c.client.close();
  }
  if (!ok) {
    o.out(
      "Baoboo hasn't stopped yet. To check it, run:\n  baoboo status\nIf it's still stuck, press Ctrl-C in the Terminal window where Baoboo runs, or choose Take my AIs offline in the Baoboo app's menu.",
    );
    return "timeout";
  }
  return "stopped";
}

export async function nudgeRunner(home: string): Promise<void> {
  const c = await connectRunner(home, { timeoutMs: 1000 });
  if (!c.ok) return;
  await c.client.request("reload").catch(() => undefined);
  c.client.close();
}

export async function waitEngineReleased(
  home: string,
  deviceId: string,
  o: { out: Out; waitMs?: number },
): Promise<boolean> {
  const lock = path.join(home, "agents", deviceId, "engine.lock");
  if (!readLock(lock)) return true;
  await nudgeRunner(home);
  return waitFor(
    () => readLock(lock) === undefined,
    o.waitMs ?? 45 * 60_000,
    () => o.out("…waiting for this AI to finish what it is working on."),
    2000,
  );
}
