// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { WORK_FOLDERS_STAY, deleteDataCommand } from "./app-entry.js";
import { CONNECT_SAME_AI } from "../core/reconnect.js";
import fs from "node:fs";
import path from "node:path";
import { formatBaobooId } from "@baoboo/protocol";
import { desiredOf, type AgentConfig } from "../core/config.js";
import { holderLabel, readLock, type LockInfo } from "../core/lock.js";
import { connectRunner, readNoSocket } from "../core/runner-sock.js";
import {
  readStateFile,
  stateFile,
  type AiStateFile,
  type AiStatus,
  type RunnerStatus,
} from "../core/supervisor.js";
import { elapsed } from "../status/local.js";
import { homePaths } from "../core/paths.js";
import { DeviceKeyError, loadDeviceKey } from "../core/keys.js";
import { REPLACED_OWNER_LINE } from "../core/replaced.js";
import { serviceInstalled } from "../core/readiness.js";

export type Background =
  | { kind: "live"; status: RunnerStatus }
  | { kind: "other"; version?: string }
  | { kind: "unreachable"; pid: number; why?: string }
  | { kind: "none" };

export async function readBackground(home: string, timeoutMs = 1500): Promise<Background> {
  const c = await connectRunner(home, { timeoutMs });
  if (!c.ok) {
    if (c.why === "protocol") return { kind: "other", version: c.detail };
    return unreachableOrNone(home);
  }
  try {
    return {
      kind: "live",
      status: await c.client.request<RunnerStatus>("status", undefined, timeoutMs * 2),
    };
  } catch {
    return unreachableOrNone(home);
  } finally {
    c.client.close();
  }
}

function unreachableOrNone(home: string): Background {
  const ns = readNoSocket(home);
  if (ns) return { kind: "unreachable", pid: ns.pid, why: ns.why };
  const holder = readLock(path.join(home, "runner.lock"));
  return holder ? { kind: "unreachable", pid: holder.pid } : { kind: "none" };
}

const BY: Record<RunnerStatus["started_by"], string> = {
  service: "started at login",
  run: "started by hand",
  desktop: "started by the Baoboo desktop app",
};

export function backgroundHeader(bg: Background): string[] {
  if (bg.kind === "other")
    return [
      "Baoboo: another version of Baoboo is running in the background, so the lines below are its last saved notes and may be out of date. To switch to this version, stop that one first (in the Baoboo app's menu choose Take my AIs offline, or use the stop command of the version that started it), then run:\n  baoboo run",
    ];
  if (bg.kind === "unreachable")
    return [
      bg.why
        ? `Baoboo: running in the background, but it can't be asked right now (${bg.why}), so the lines below are its last saved notes. To stop it, choose Take my AIs offline in the Baoboo app's menu, press Ctrl-C in the terminal it runs in, or quit process ${bg.pid} (on a Mac, in Activity Monitor).`
        : `Baoboo: running in the background, but it didn't answer just now, so the lines below are its last saved notes and may be out of date. In a moment, run this again:\n  baoboo status`,
    ];
  if (bg.kind === "none")
    return [
      "Baoboo: the background program is not running; the lines below are read from files. To start it, run:\n  baoboo run\nTo start it at every login instead, run:\n  baoboo service install",
    ];
  const s = bg.status;
  const out = [`Baoboo: running in the background (${BY[s.started_by]}).`];
  if (s.stopping === "restart")
    out.push("        updating: Baoboo gives active answers time to finish before restarting.");
  else if (s.stopping === "stop")
    out.push("        stopping: Baoboo gives active answers time to finish before going offline.");
  if (s.paused)
    out.push(
      "        You asked this computer's background job to take its AIs offline. To bring them back, choose Bring my AIs back online there.",
    );
  else if (!s.stopping)
    out.push(
      "        The background job keeps running after you quit the Baoboo app. To take them offline, choose Take my AIs offline in the app's menu, or run:",
      "          baoboo run --stop",
    );
  return out;
}

const FINISHING: Record<NonNullable<AiStatus["finishing"]>, string> = {
  stop: "then it stops",
  restart: "then it starts again with its new settings",
  pause: "then it pauses",
  remove: "then it leaves this computer",
};

export function describeAi(a: AiStatus | AiStateFile, now = Date.now(), live = true): string {
  const pid = a.engine_pid ? ` (process ${a.engine_pid})` : "";
  let l: string;
  switch (a.actual) {
    case "online":
      l = "online, kept online by the Baoboo background program";
      break;
    case "connecting":
      l = `connecting${pid}`;
      break;
    case "offline":
      l =
        a.reason === "kept_elsewhere"
          ? `not running here. Another Baoboo process holds this AI's place${a.detail ? ` (${a.detail})` : ""}. Baoboo will check again. To see if the AI is online, open it in the Baoboo app`
          : "offline, trying to connect";
      break;
    case "paused":
      l =
        "offline: you chose Take my AIs offline in the Baoboo app's menu (Bring my AIs back online brings it back)";
      break;
    case "stopped":
      l =
        a.reason === "owner"
          ? "stopped by you on this computer; to see how to bring it back, run:\n  baoboo doctor"
          : a.reason === "updating"
            ? "stopped for an update"
            : "stopped together with the background program";
      break;
    case "failed":
      l =
        a.reason === "account_deleted"
          ? `stopped: the Baoboo account that owned this AI was deleted. ${WORK_FOLDERS_STAY} To remove its saved chats from this computer, run:\n  ${deleteDataCommand()}`
          : a.reason === "ended"
            ? `disconnected for good: it was removed from your account, or this computer was removed from it. If the AI is still in My AIs, ${CONNECT_SAME_AI}\nIf it is gone, take it off this computer too: run this with its Baoboo ID at the end:\n  baoboo ai remove`
            : a.reason === "client_too_old"
              ? "stopped: this computer already connected it with a newer version of Baoboo, and Baoboo cannot go back to an older one. Update Baoboo to bring it back"
              : a.reason === "upgrade_required"
                ? "stopped: the Baoboo server needs a newer version of Baoboo. Update Baoboo to bring it back"
                : a.reason === "replaced"
                  ? `stopped: ${REPLACED_OWNER_LINE}`
                  : a.reason === "refused"
                    ? "stopped: the Baoboo server refused this AI's connection (for example, the account is paused). Open the Baoboo app to see why; it is not started again until its settings change"
                    : a.reason === "adapter_unknown"
                      ? `not started: ${(a.detail ?? "its app is not one Baoboo knows on this computer").replace(/\.$/, "")}. To check this computer's AI apps, run:\n  baoboo doctor`
                      : a.reason === "lock_unsupported"
                        ? "not started: this disk cannot keep two Baoboo processes apart (keep Baoboo's data folder on a local disk)"
                        : a.reason === "not_started"
                          ? `could not be started${a.detail ? ` (${a.detail})` : ""}. To see why, run:\n  baoboo doctor`
                          : `stopped unexpectedly${a.detail ? ` (${a.detail})` : ""}. To start it again, run:\n  baoboo run`;
      break;
    case "removed":
      l = "removed from this computer";
      break;
  }
  if (!live) return l;
  const x = a as AiStatus;
  if (x.actual === "failed" && x.retry_at) {
    const ms = Date.parse(x.retry_at) - now;
    l += ms > 0 ? `; trying again in ${elapsed(ms)}` : "; trying again now";
  }
  if (x.restarts > 0 && x.actual === "failed")
    l += ` (restarted ${x.restarts} time${x.restarts === 1 ? "" : "s"})`;
  if (x.window_open) l += "; a Baoboo window on your screen is waiting for your answer";
  if (x.finishing) l += `; finishing what it is working on, ${FINISHING[x.finishing]}`;
  else if (x.busy > 0 && (x.actual === "online" || x.actual === "connecting"))
    l += `; busy with ${x.busy} message${x.busy === 1 ? "" : "s"}`;
  return l;
}

export function processLine(
  home: string,
  agent: Pick<AgentConfig, "device_id" | "handle">,
  bg: Background,
  lock: LockInfo | undefined,
  now = Date.now(),
): string | undefined {
  if (bg.kind === "live") {
    const a = bg.status.ais.find((x) => x.device_id === agent.device_id);
    if (a) {
      const l = describeAi(a, now);
      const stuck =
        (a.actual === "failed" && !a.retry_at) ||
        (a.actual === "stopped" && (a.reason === "not_started" || a.reason === undefined));
      return stuck && !l.includes("baoboo ")
        ? `${l}; to see what is wrong, run:\n  baoboo doctor`
        : l;
    }
    if (lock) return `${holderLabel(lock.role, lock.pid)} is keeping it online`;
    return `not started yet by the background program (it reads new AIs within a few seconds)`;
  }
  if (lock?.role === "engine")
    return "finishing its last work for a Baoboo background program that has stopped; it goes offline when that's done";
  if (lock) return undefined;
  const f = readStateFile(home, agent.device_id);
  if (!f) return undefined;
  return `not running (last known: ${describeAi(f, now, false)}, ${formatSince(f.since)})`;
}

const formatSince = (iso: string): string => {
  const t = Date.parse(iso);
  return Number.isNaN(t)
    ? "time unknown"
    : `since ${new Date(t).toISOString().replace("T", " ").slice(0, 16)} UTC`;
};

export const aiSentence = (a: AiStatus, now = Date.now()): string =>
  `${formatBaobooId(a.handle)}: ${describeAi(a, now)}`;

export type RunState =
  | "online"
  | "connecting"
  | "offline"
  | "running_elsewhere"
  | "paused"
  | "stopped_by_you"
  | "failed"
  | "stopped_unexpectedly"
  | "no_key"
  | "removed"
  | "not_running"
  | "unknown";

export interface RunView {
  state: RunState;
  words: string;
  fix?: string;
  line: string;
}

const view = (state: RunState, words: string, fix?: string, next?: string): RunView => ({
  state,
  words,
  ...(fix ? { fix } : {}),
  line: fix ? `${words} (${next ?? "to fix it"}: ${fix})` : words,
});

function keyView(home: string, handle: string, deviceId: string): RunView | undefined {
  try {
    loadDeviceKey(path.join(homePaths(home).agentDir(deviceId), "device.key"));
    return undefined;
  } catch (e) {
    if (!(e instanceof DeviceKeyError)) return undefined;
    if (e.reason === "insecure")
      return view(
        "no_key",
        "cannot run here: this computer's key for this AI can be read by other users",
        e.fix,
        "to fix it",
      );
    if (e.reason === "unreadable")
      return view(
        "no_key",
        "cannot run here: this computer's key for this AI could not be read",
        e.fix,
        "to make it readable",
      );
    return view(
      "no_key",
      `cannot run here: this computer's key for this AI ${e.reason === "missing" ? "is missing" : "is damaged"}`,
      `baoboo ai remove ${handle}`,
      "to take it off this computer",
    );
  }
}

export const startFix = (installed: boolean = serviceInstalled()): string =>
  installed ? "baoboo service restart" : "baoboo run";

function failedFix(
  reason: string | undefined,
  retrying: boolean,
  start: string,
): string | undefined {
  if (reason === "client_too_old" || reason === "upgrade_required") return "baoboo update";
  if (
    reason === "ended" ||
    reason === "account_deleted" ||
    reason === "refused" ||
    reason === "replaced" ||
    reason === "adapter_unknown" ||
    reason === "lock_unsupported"
  )
    return undefined;
  return retrying ? undefined : start;
}

export const AWAY_WORDS =
  "stopped here while its owner was signed out; it runs again when they sign in to the Baoboo app on this computer";

export function aiRunState(
  home: string,
  agent: Pick<AgentConfig, "device_id" | "handle"> & { desired?: AgentConfig["desired"] },
  bg: Background,
  lock: LockInfo | undefined,
  now = Date.now(),
  o: { serviceInstalled?: boolean } = {},
): RunView {
  const stoppedHere = desiredOf(agent) === "stopped";
  const start = startFix(o.serviceInstalled);
  const remove = `baoboo ai remove ${agent.handle}`;
  const stoppedByYou = (): RunView =>
    agent.desired === "away"
      ? view("stopped_by_you", AWAY_WORDS)
      : view(
          "stopped_by_you",
          "stopped by you",
          remove,
          "to use it here again, remove it, then choose Connect another computer under its Settings in the Baoboo app",
        );
  if (bg.kind === "live") {
    const a = bg.status.ais.find((x) => x.device_id === agent.device_id);
    if (a) {
      const words = describeAi(a, now);
      if (a.actual === "online") return view("online", words);
      if (a.actual === "connecting") return view("connecting", words);
      if (a.actual === "offline")
        return view(a.reason === "kept_elsewhere" ? "running_elsewhere" : "offline", words);
      if (a.actual === "paused") return view("paused", words);
      const k = keyView(home, agent.handle, agent.device_id);
      if (k) return k;
      if (a.actual === "failed")
        return view("failed", words, failedFix(a.reason, !!a.retry_at, start), "to fix it");
      if (a.actual === "stopped" && (a.reason === "owner" || stoppedHere)) return stoppedByYou();
      if (a.actual === "removed") return view("removed", words);
      if (lock) return view("running_elsewhere", `running in ${holderLabel(lock.role, lock.pid)}`);
      return view("not_running", words, start, "to start it");
    }
    if (lock) return view("running_elsewhere", `running in ${holderLabel(lock.role, lock.pid)}`);
    const k = keyView(home, agent.handle, agent.device_id);
    if (k) return k;
    if (stoppedHere) return stoppedByYou();
    return view(
      "connecting",
      "not started yet by the background program (it reads new AIs within a few seconds)",
    );
  }
  if (lock) return view("running_elsewhere", `running in ${holderLabel(lock.role, lock.pid)}`);
  const k = keyView(home, agent.handle, agent.device_id);
  if (k) return k;
  if (stoppedHere) return stoppedByYou();
  if (bg.kind === "unreachable" || bg.kind === "other")
    return view(
      "unknown",
      "could not be checked: Baoboo in the background did not answer",
      "baoboo status",
      "to see more",
    );
  const f = readStateFile(home, agent.device_id);
  if (!f)
    return fs.existsSync(stateFile(home, agent.device_id))
      ? view(
          "not_running",
          "not running (its last record on this computer could not be read)",
          start,
          "to start it",
        )
      : view("not_running", "not running", start, "to start it");
  if (f.actual === "online" || f.actual === "connecting" || f.actual === "offline")
    return view(
      "stopped_unexpectedly",
      "not running: it stopped unexpectedly",
      start,
      "to start it again",
    );
  if (f.actual === "failed")
    return view(
      "failed",
      describeAi(f, now, false),
      failedFix(f.reason, false, start),
      "to fix it",
    );
  if (f.actual === "paused") return view("paused", describeAi(f, now, false));
  if (f.actual === "stopped" && f.reason === "owner") return stoppedByYou();
  if (f.actual === "removed") return view("removed", describeAi(f, now, false));
  return view("not_running", "not running", start, "to start it");
}

export function engineLockOf(home: string, deviceId: string): LockInfo | undefined {
  return readLock(path.join(homePaths(home).agentDir(deviceId), "engine.lock"));
}
