// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { OWNER_STOP_SIGNALS, onSignals } from "../core/stop-signals.js";
import { settleRunningGroups } from "../headless/proc.js";
import { UnusableAdapterError } from "../adapters/select.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { CLOSE_CODES } from "@baoboo/protocol";
import { realAutoUpdateDeps, startAutoUpdater, type UpdaterStop } from "../core/auto-update.js";
import { createUpdateWatch, guardStartup } from "../core/update-guard.js";
import { appBundleOf } from "./app-entry.js";
import { acquireLock } from "../core/lock.js";
import { migrateBeforeEngines, runnerLockPath } from "../core/migrate/runner.js";
import { ConfigStore, serverUrl } from "../core/config.js";
import { startHostRulesUpdater } from "../core/host-rules-update.js";
import { stopBackground } from "./background-control.js";
import type { RestartObservation } from "./install-readiness.js";
import {
  ENGINE_EXIT,
  RESTART_EXIT,
  startSupervisor,
  type RunnerStatus,
} from "../core/supervisor.js";
import { allEnded, runCommand, type RunHandle } from "./run.js";
import {
  SERVICE_ENV,
  SERVICE_LABEL,
  migrateInstalledService,
  serviceStartNotice,
} from "./service.js";
import { checkStartGate, GATE_EXIT, GateRefusal, type GateRole } from "../core/migrate/gate.js";

type Out = (l: string) => void;

export async function restartSupervisorForUpdate(
  service: boolean | undefined,
  stop: (mode: "restart") => Promise<number>,
): Promise<RestartObservation> {
  if (!service) return { kind: "none" };
  return { kind: (await stop("restart")) === RESTART_EXIT ? "requested" : "stopped" };
}

export async function runMain(o: {
  home: string;
  agent?: string;
  stop?: boolean;
  env?: NodeJS.ProcessEnv;
  out?: Out;
}): Promise<number> {
  const env = o.env ?? process.env;
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const gate = (role: GateRole): boolean => {
    const g = checkStartGate({ home: o.home, role });
    if (!g.ok) out(g.refusal.message);
    return g.ok;
  };
  if (o.stop) return gate("readonly") ? stopCommand(o.home, out) : GATE_EXIT;
  if (o.agent && env.BAOBOO_ENGINE === "1" && typeof process.send === "function")
    return gate("engine") ? engineMain({ home: o.home, agent: o.agent, env, out }) : GATE_EXIT;
  const mig = migrateInstalledService({ agent: o.agent, env, readOnly: true });
  const startNotice = async (): Promise<void> => {
    if (!wantsStartNotice(mig, env)) return;
    const notice = await serviceStartNotice({ home: o.home, env });
    if (notice) out(notice);
  };
  if (o.agent && !mig.thisProcess) {
    if (!((await throughRunner(o.home, env, out)) && gate("normal"))) return GATE_EXIT;
    await startNotice();
    return singleMain({ home: o.home, agent: o.agent, env, out });
  }
  if (!gate("supervisor")) return GATE_EXIT;
  if (mig.wouldMigrate) out("The login item will be updated when the update finishes.");
  await startNotice();
  return supervisorMain({
    home: o.home,
    env,
    out,
    service: mig.thisProcess || underService(env),
  });
}

async function throughRunner(home: string, env: NodeJS.ProcessEnv, out: Out): Promise<boolean> {
  const release = acquireLock(runnerLockPath(home), "run");
  if (!release) return true;
  try {
    const mig = await migrateBeforeEngines({ home, env, out });
    mig?.stop();
    return true;
  } catch (e) {
    if (!(e instanceof GateRefusal)) throw e;
    out(e.message);
    return false;
  } finally {
    release();
  }
}

export const wantsStartNotice = (
  mig: { thisProcess: boolean; wouldMigrate?: boolean },
  env: NodeJS.ProcessEnv,
): boolean => !mig.thisProcess && !underService(env) && !mig.wouldMigrate;

export const SIGNAL_EXIT = 143;

export const underService = (env: NodeJS.ProcessEnv): boolean =>
  env[SERVICE_ENV] === "1" || env.XPC_SERVICE_NAME === SERVICE_LABEL;

async function singleMain(o: {
  home: string;
  agent: string;
  env: NodeJS.ProcessEnv;
  out: Out;
}): Promise<number> {
  const h = runCommand({
    home: o.home,
    agent: o.agent,
    out: o.out,
    env: o.env === process.env ? undefined : o.env,
  });
  const stop = (): void => {
    h.stop();
    void settleRunningGroups().finally(() => process.exit(0));
  };
  onSignals([...OWNER_STOP_SIGNALS, "SIGTERM"], stop);
  await allEnded(h);
  h.stop();
  o.out("This run has no AI left to keep online, so it stopped. The lines above say why.");
  return 0;
}

export const TAKEN_RETRY_MS = 30_000;

export async function startWhenFree<R extends { ok: boolean }>(
  start: () => Promise<R>,
  o: { service: boolean; out: Out; sleep?: (ms: number) => Promise<void>; retryMs?: number },
): Promise<R> {
  let r = await start();
  if (r.ok || !o.service) return r;
  o.out(
    "Baoboo is already running in another window. This one waits and takes over when that one stops.",
  );
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
  while (!r.ok) {
    await sleep(o.retryMs ?? TAKEN_RETRY_MS);
    r = await start();
  }
  return r;
}

async function supervisorMain(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  out: Out;
  service: boolean;
}): Promise<number> {
  const guarded = await guardStart(o);
  if (guarded !== undefined) return guarded;
  const startedBy: RunnerStatus["started_by"] =
    o.env.BAOBOO_STARTED_BY === "desktop" ? "desktop" : o.service ? "service" : "run";
  let updater: UpdaterStop | undefined;
  let tooOld = false;
  const supRef: { sup?: { stop: (how: "restart" | "stop") => Promise<unknown> } } = {};
  const watch = createUpdateWatch({
    home: o.home,
    version: CLIENT_VERSION,
    out: o.out,
    service: o.service,
    stop: (how) => void supRef.sup?.stop(how),
  });
  const r = await startWhenFree(
    () =>
      startSupervisor({
        home: o.home,
        version: CLIENT_VERSION,
        startedBy,
        service: o.service,
        out: o.out,
        env: o.env,
        onFirstOnline: () => watch.onFirstOnline(),
        onEngineCrash: () => watch.onEngineCrash(),
        onTooOld: () => {
          tooOld = true;
          updater?.nudge(() => tooOld);
        },
      }),
    { service: o.service, out: o.out },
  );
  if (!r.ok) {
    o.out(`Baoboo is already running. To see which AIs are online, run:\n  baoboo status`);
    return 0;
  }
  const sup = r.supervisor;
  supRef.sup = sup;
  if (startedBy !== "desktop" && !appBundleOf()) watch.arm();
  const st = sup.status();
  o.out(
    st.ais.length === 0
      ? "Baoboo is running, but no AI is connected on this computer yet. To connect one, run this in another terminal:\n  baoboo setup\nIt goes online here by itself."
      : "Baoboo is running. To see which AIs are online, run this in another terminal:\n  baoboo status\nTo stop Baoboo here, press Ctrl-C.",
  );
  let stopUpdater: UpdaterStop | undefined;
  if (startedBy !== "desktop" && !o.env.BAOBOO_NO_UPDATE_CHECK) {
    updater = stopUpdater = startAutoUpdater(
      realAutoUpdateDeps({
        home: o.home,
        env: o.env,
        inFlight: () => sup.busy(),
        log: { info: (m) => o.out(m), warn: (m) => o.out(m) },
        restartService: () => restartSupervisorForUpdate(o.service, (mode) => sup.stop(mode)),
      }),
    );
  }
  const stopRules = startHostRulesUpdater({
    home: o.home,
    server: () => {
      try {
        return serverUrl(new ConfigStore(o.home).load(), o.env);
      } catch {
        return undefined;
      }
    },
    log: (m) => o.out(m),
  });
  const stop = (): void => void sup.stop("stop");
  let terminated = false;
  const term = (): void => {
    if (!sup.status().stopping) terminated = true;
    stop();
  };
  const offStop = onSignals(OWNER_STOP_SIGNALS, stop);
  process.on("SIGTERM", term);
  const code = await sup.done;
  tooOld = false;
  watch.onCleanStop();
  watch.disarm();
  stopUpdater?.();
  stopRules();
  offStop();
  process.off("SIGTERM", term);
  if (code === 0 && terminated && o.service) {
    o.out("Baoboo was stopped by a signal.");
    return SIGNAL_EXIT;
  }
  o.out(
    code === 0
      ? "Baoboo stopped."
      : "Baoboo stopped for an update. To check that it started again, run:\n  baoboo status",
  );
  return code;
}

function guardStart(o: {
  home: string;
  out: Out;
  service?: boolean;
  env: NodeJS.ProcessEnv;
}): Promise<number | undefined> {
  if (o.env.BAOBOO_STARTED_BY === "desktop" || appBundleOf()) return Promise.resolve(undefined);
  return guardStartup({
    home: o.home,
    version: CLIENT_VERSION,
    out: o.out,
    service: !!o.service,
    restartExit: RESTART_EXIT,
  });
}

async function stopCommand(home: string, out: Out): Promise<number> {
  const r = await stopBackground(home, { out });
  if (r === "none") out("Baoboo is not running here.");
  if (r === "stopped")
    out("Baoboo's background program stopped. To start it again, run:\n  baoboo run");
  return r === "stopped" || r === "none" ? 0 : 1;
}


type ToParent =
  | { t: "up"; boundMs: number }
  | { t: "rt"; state: string }
  | { t: "busy"; n: number }
  | { t: "working"; n: number }
  | { t: "window"; kind: "roster" | "approval"; open: boolean };

export const startFailureExit = (e: unknown): number =>
  e instanceof UnusableAdapterError ? ENGINE_EXIT.unusable : ENGINE_EXIT.notFound;

export async function engineMain(o: {
  home: string;
  agent: string;
  env: NodeJS.ProcessEnv;
  out: Out;
}): Promise<number> {
  const send = (m: ToParent): void => {
    try {
      if (process.connected) process.send?.(m);
    } catch {
    }
  };
  let skipped: "held" | "unsupported" | undefined;
  let lost = false;
  let h: RunHandle;
  try {
    h = runCommand({
      home: o.home,
      agent: o.agent,
      role: "engine",
      autoUpdate: false,
      out: o.out,
      onWindow: (kind, open) => send({ t: "window", kind, open }),
      onSkipped: (_a, why) => (skipped = why),
      onLost: () => (lost = true),
      teamSend: (m) => send(m as unknown as ToParent),
    });
  } catch (e) {
    o.out(e instanceof UnusableAdapterError ? e.message : `${o.agent}: ${(e as Error).message}`);
    return startFailureExit(e);
  }
  if (h.engines.length === 0)
    return skipped === "unsupported" ? ENGINE_EXIT.unsupported : ENGINE_EXIT.held;
  const engine = h.engines[0]!;
  send({ t: "up", boundMs: h.drainBoundMs });
  send({ t: "rt", state: engine.realtime.state });
  engine.realtime.on("state", (s) => send({ t: "rt", state: s }));
  let lastBusy = -1;
  const poll = setInterval(() => {
    const n = h.deliveries();
    if (n !== lastBusy) send({ t: "busy", n });
    lastBusy = n;
    if (lost) finish(ENGINE_EXIT.held);
  }, 1000);
  let finishing = false;
  let resolveCode!: (c: number) => void;
  const code = new Promise<number>((r) => (resolveCode = r));
  let working: NodeJS.Timeout | undefined;
  const finish = (c: number, boundMs?: number): void => {
    if (finishing) return;
    finishing = true;
    clearInterval(poll);
    if (c !== ENGINE_EXIT.drained) {
      h.stop();
      return resolveCode(c);
    }
    let lastWorking = -1;
    const sayWorking = (): void => {
      const n = h.working();
      if (n !== lastWorking) send({ t: "working", n });
      lastWorking = n;
    };
    working = setInterval(sayWorking, 500);
    void h.drain(boundMs).then(() => {
      clearInterval(working);
      resolveCode(c);
    });
    setTimeout(sayWorking, 0);
  };
  process.on("message", (raw: unknown) => {
    const m = (raw ?? {}) as { t?: unknown; boundMs?: unknown };
    if (m.t === "stop_now") {
      clearInterval(poll);
      clearInterval(working);
      finishing = true;
      h.stop();
      return resolveCode(ENGINE_EXIT.drained);
    }
    if (m.t === "drain")
      finish(ENGINE_EXIT.drained, typeof m.boundMs === "number" ? m.boundMs : undefined);
    else h.team?.onMessage(raw);
  });
  process.on("disconnect", () => {
    h.team?.disconnected();
    finish(ENGINE_EXIT.drained);
  });
  onSignals([...OWNER_STOP_SIGNALS, "SIGTERM"], () => finish(ENGINE_EXIT.drained));
  void allEnded(h).then(() => finish(endedExit(h.engines)));
  return code;
}

export function endedExit(
  engines: ReadonlyArray<{
    lastFatal?: {
      code: number;
      upgrade?: "client_too_old" | "other";
      refused?: boolean;
      replaced?: boolean;
      accountDeleted?: boolean;
    };
  }>,
): number {
  const up = engines.find((e) => e.lastFatal?.code === CLOSE_CODES.upgrade_required)?.lastFatal;
  if (!up && engines.some((e) => e.lastFatal?.replaced)) return ENGINE_EXIT.replaced;
  if (!up && engines.some((e) => e.lastFatal?.accountDeleted)) return ENGINE_EXIT.accountDeleted;
  if (!up)
    return engines.some((e) => e.lastFatal?.refused) ? ENGINE_EXIT.refused : ENGINE_EXIT.ended;
  return up.upgrade === "client_too_old" ? ENGINE_EXIT.tooOld : ENGINE_EXIT.upgradeRequired;
}
