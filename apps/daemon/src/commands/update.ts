// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { APP_UPDATES_ITSELF } from "../core/update-words.js";
import { failedText } from "../core/cli-error.js";
import { restartLoginService } from "./service.js";
import {
  INCONCLUSIVE,
  NO_REPLY,
  readinessDecision,
  readinessGuidance,
  readinessVersion,
  restartRecovery,
  type RestartObservation,
} from "./install-readiness.js";
import {
  collectInstallReceipt,
  failedInstallGuidance,
  installResult,
  installerEnv,
  limitInstallerDrain,
  type InstallRun,
} from "../core/install-recovery.js";
import { anyRunning } from "../core/lock.js";
import { baobooHome } from "../core/paths.js";
import { platformSupport } from "../core/platform.js";
import { bakedDlBase, isReleaseBuild } from "../core/buildflags.js";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "../core/host-spawn.js";
import { compareVersions, versionInfo } from "../version.js";
import {
  hasValidSha256,
  MISSING_SHA256_MESSAGE,
  parseLatestJson,
} from "@baoboo/protocol/release-accept";
import { fetchSigned, NO_RELEASE_KEY_MESSAGE, QUIET_RETRY_WAITS_MS } from "../core/release-sig.js";
import { appBundleOf } from "./app-entry.js";
import { cleanNotes, recordInstalled } from "../core/update-guard.js";
import { ClientVersionSchema, MIGRATION_DEVICE_ROUTES } from "@baoboo/protocol";
import { ApiClient } from "../api/client.js";
import { DeviceAuth } from "../api/auth.js";
import { serverSays } from "../api/errors.js";
import { ConfigStore, serverUrl } from "../core/config.js";
import { loadDeviceKey } from "../core/keys.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export const dlBaseFile = (home: string): string => path.join(home, "dl-base");

const isLoopbackHost = (h: string): boolean =>
  h === "localhost" || /^127(\.\d{1,3}){3}$/.test(h) || h === "[::1]" || h === "::1";

function updateFailedText(intro: string, e: unknown): string {
  return e instanceof Error && e.message === NO_RELEASE_KEY_MESSAGE
    ? NO_RELEASE_KEY_MESSAGE
    : failedText(intro, e);
}

export function acceptableDlBase(raw: string, release: boolean = isReleaseBuild()): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && !release && isLoopbackHost(u.hostname);
}

function rawDlBase(env: NodeJS.ProcessEnv, home?: string): string | undefined {
  const fromEnv = env.BAOBOO_DL_BASE?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  if (home) {
    try {
      const saved = fs.readFileSync(dlBaseFile(home), "utf8").trim();
      if (saved) return saved.replace(/\/+$/, "");
    } catch {
    }
  }
  return undefined;
}

export function dlBase(
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
  release: boolean = isReleaseBuild(),
  baked: string = bakedDlBase(),
): string | undefined {
  if (release) {
    const b = baked.trim().replace(/\/+$/, "");
    return b && acceptableDlBase(b, true) ? b : undefined;
  }
  const raw = rawDlBase(env, home);
  return raw && acceptableDlBase(raw, release) ? raw : undefined;
}

export const dlBaseRefused = (
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
  release: boolean = isReleaseBuild(),
  baked: string = bakedDlBase(),
): boolean => {
  if (release) {
    const b = baked.trim();
    return !!b && !acceptableDlBase(b, true);
  }
  const raw = rawDlBase(env, home);
  return !!raw && !acceptableDlBase(raw, release);
};

export const NOT_HTTPS_MESSAGE_RELEASE =
  "This copy has an invalid update address. To get a current copy, open heybaoboo.com and follow the install steps for your computer.";
export const NOT_HTTPS_MESSAGE =
  "The update address must start with https:// (an address that is not encrypted could be changed on the way). Set BAOBOO_DL_BASE to a valid https:// download address, then try again.";

export const NO_BASE_MESSAGE =
  "This copy of Baoboo does not know where updates are published (it was not installed with the install command, or the address was removed).\n" +
  "To get a current copy, open heybaoboo.com and follow the install steps for your computer.";

export const NO_BASE_MESSAGE_RELEASE =
  "This copy of the baoboo program does not know where updates are published. To get a current copy, open heybaoboo.com and follow the install steps for your computer.";

export const OLDER_OFFER_TEXT =
  "Baoboo kept your copy because the server would refuse this version, so try again when another update is available.";
const KEPT_NEWER_COPY = "The offered Baoboo is older than yours, so Baoboo kept your copy.";
const CANNOT_VERIFY_OFFER =
  "Baoboo kept your copy because it couldn't check this version with the server, so check your connection and try again.";

type OfferVerdict = "accepted" | "refused" | "unknown";

async function checkForcedOffer(
  home: string,
  env: NodeJS.ProcessEnv,
  f: typeof fetch,
  current: string,
  offered: string,
): Promise<OfferVerdict> {
  if (!ClientVersionSchema.safeParse(offered).success) return "unknown";
  try {
    const offerHeader = { "baoboo-client": `baoboo-daemon/${offered}` };
    const store = new ConfigStore(home);
    const config = store.load();
    const server = serverUrl(config, env);
    const authVersion = compareVersions(offered, current) >= 0 ? offered : current;
    const api = new ApiClient({
      baseUrl: server,
      clientName: `baoboo-daemon/${authVersion}`,
      fetch: f,
      maxRetries: 0,
      requestTimeoutMs: 8_000,
    });
    const { data: health } = await api.request("GET", "/healthz", {
      auth: false,
      headers: offerHeader,
    });
    if ((health as { status?: unknown } | null)?.status !== "ok") return "unknown";
    const floorRead = MIGRATION_DEVICE_ROUTES.version_floor_get;
    for (const agent of config.agents) {
      const id = agent.device_id;
      const key = loadDeviceKey(path.join(store.paths.agentDir(id), "device.key"));
      api.setTokenProvider(new DeviceAuth(api, id, key));
      try {
        const { data } = await api.request(floorRead.method, floorRead.path, {
          headers: offerHeader,
          schema: floorRead.responses[200],
        });
        if (data.device_id.toLowerCase() !== id.toLowerCase()) return "unknown";
        if (compareVersions(offered, data.minimum_version) < 0) return "refused";
      } catch (e) {
        if (!serverSays(e, "device_revoked")) throw e;
      }
    }
    return "accepted";
  } catch (e) {
    return serverSays(e, "upgrade_required") ? "refused" : "unknown";
  }
}

export interface LatestInfo {
  version: string;
  url?: string;
  sha256?: string;
  released_at?: string;
  notes_en?: string;
}

export async function fetchLatest(
  base: string,
  f: typeof fetch = fetch,
  timeoutMs = 8000,
  keys?: string[],
  retryWaitsMs?: readonly number[],
): Promise<LatestInfo> {
  const bytes = await fetchSigned(f, base, "latest.json", {
    timeoutMs,
    ...(keys ? { keys } : {}),
    ...(retryWaitsMs ? { retryWaitsMs, retryBudgetMs: timeoutMs } : {}),
  });
  const j: LatestInfo = parseLatestJson(bytes);
  const notes = cleanNotes(j.notes_en);
  if (notes) j.notes_en = notes;
  else delete j.notes_en;
  return j;
}

export async function updateCommand(o: {
  home?: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  out?: (l: string) => void;
  checkOnly?: boolean;
  runScript?: (script: string, env: NodeJS.ProcessEnv) => Promise<number | InstallRun>;
  restartService?: (
    options: Parameters<typeof restartLoginService>[1],
  ) => ReturnType<typeof restartLoginService>;
  platform?: NodeJS.Platform;
  force?: boolean;
  checkOffer?: (version: string) => Promise<OfferVerdict>;
  releaseKeys?: string[];
  release?: boolean;
  bakedBase?: string;
  execPath?: string;
}): Promise<number> {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  if (appBundleOf(o.execPath)) {
    out(APP_UPDATES_ITSELF);
    return 0;
  }
  if (!o.runScript && !platformSupport(o.platform).shellUpdate && !o.checkOnly) {
    out(
      "Updating from here is not available on this system yet. Install the new version the way you installed this one.",
    );
    return 1;
  }
  const f = o.fetch ?? fetch;
  const quiet = o.fetch ? undefined : QUIET_RETRY_WAITS_MS;
  const release = o.release ?? isReleaseBuild();
  const baked = o.bakedBase ?? bakedDlBase();
  const base = dlBase(env, o.home, release, baked);
  if (!base) {
    out(
      dlBaseRefused(env, o.home, release, baked)
        ? release
          ? NOT_HTTPS_MESSAGE_RELEASE
          : NOT_HTTPS_MESSAGE
        : release
          ? NO_BASE_MESSAGE_RELEASE
          : NO_BASE_MESSAGE,
    );
    return 1;
  }
  const cur = versionInfo().version;
  let latest: LatestInfo;
  try {
    latest = await fetchLatest(base, f, 8000, o.releaseKeys, quiet);
  } catch (e) {
    out(updateFailedText("Could not check for a new version.", e));
    return 1;
  }
  const cmp = compareVersions(latest.version, cur);
  if (cmp < 0 && !o.force) {
    out(KEPT_NEWER_COPY);
    return 0;
  }
  if (cmp === 0 && !o.force) {
    out("This Baoboo is the newest version.");
    return 0;
  }
  if (!hasValidSha256(latest)) {
    out(MISSING_SHA256_MESSAGE);
    return 1;
  }
  if (o.force) {
    const verdict = o.checkOffer
      ? await o.checkOffer(latest.version)
      : await checkForcedOffer(o.home ?? baobooHome(), env, f, cur, latest.version);
    if (verdict !== "accepted") {
      out(verdict === "refused" ? OLDER_OFFER_TEXT : CANNOT_VERIFY_OFFER);
      return verdict === "refused" ? 0 : 1;
    }
  }
  if (o.checkOnly) {
    out(
      cmp < 0
        ? "An older Baoboo is available. To go back to it, run:\n  baoboo update --force"
        : cmp === 0
          ? "The offered Baoboo is the same as your copy. To reinstall it, run:\n  baoboo update --force"
          : "A newer Baoboo is available. To install it, run:\n  baoboo update",
    );
    return 0;
  }
  let script: string;
  try {
    script = (
      await fetchSigned(f, base, "install.sh", {
        timeoutMs: 15000,
        ...(o.releaseKeys ? { keys: o.releaseKeys } : {}),
        ...(quiet ? { retryWaitsMs: quiet, retryBudgetMs: 15_000 } : {}),
      })
    ).toString("utf8");
  } catch (e) {
    out(updateFailedText("Could not download the installer, so nothing was changed.", e));
    return 1;
  }
  out(
    cmp < 0
      ? "Installing the older Baoboo, as you asked ..."
      : cmp === 0
        ? "Reinstalling Baoboo ..."
        : "Installing the newer Baoboo ...",
  );
  let installer: InstallRun;
  try {
    const result = await (o.runScript ?? runShell)(script, {
      ...env,
      BAOBOO_VERSION: latest.version,
      BAOBOO_DL_BASE: base,
      BAOBOO_EXPECT_SHA256: latest.sha256!,
      BAOBOO_RESTARTS_AFTER: "1",
      BAOBOO_KEEP_PREVIOUS: "1",
      ...(o.force ? { BAOBOO_FORCE: "1" } : {}),
    });
    installer = installResult(result);
  } catch {
    installer = { code: 1, kind: "launch_failed", advice: "missing" };
  }
  const { code } = installer;
  if (code !== 0) {
    out(failedInstallGuidance(installer, o.force === true));
    return code;
  }

  const restart =
    o.restartService ??
    (o.runScript ? undefined : (options) => restartLoginService(undefined, options));
  if (!restart) return code;
  const home = o.home ?? baobooHome();
  recordInstalled(home, { from: cur, to: latest.version, notes: latest.notes_en });
  const seen: { proof: RestartObservation } = { proof: { kind: "refused", reason: "unknown" } };
  try {
    await restart({
      why: "restart",
      observe: (proof) => {
        seen.proof = proof;
      },
      running: () => anyRunning(home),
      home,
      env,
    });
  } catch {
    seen.proof = { kind: "refused", reason: "failed" };
  }

  const proof = seen.proof;
  const expected = readinessVersion(latest.version) ? latest.version : undefined;
  const installed = "Baoboo's files were installed.";
  const unverified = "It hasn't verified that the new version is running.";
  if (proof.kind === "requested" || proof.kind === "none") {
    const sentence = `${installed} ${proof.kind === "requested" ? "A restart was requested." : "No background restart was requested."} ${unverified}`;
    out(
      expected
        ? readinessGuidance({
            ...readinessDecision(INCONCLUSIVE, "check", { expected }),
            sentence,
            prefix: "To check whether the new version is running, run:",
          })
        : sentence,
    );
  } else {
    const decision =
      proof.kind === "refused"
        ? restartRecovery(proof, expected)
        : readinessDecision(NO_REPLY, "manual", { attempt: "stopped", expected });
    out(
      readinessGuidance({
        ...decision,
        sentence: `${installed} ${unverified} ${decision.sentence}`,
      }),
    );
  }
  return code;
}

function runShell(script: string, env: NodeJS.ProcessEnv): Promise<InstallRun> {
  return new Promise((resolve) => {
    const p = spawn("/bin/sh", ["-s"], {
      stdio: ["pipe", "pipe", "pipe", "pipe"],
      env: installerEnv(env),
    });
    const receipt = collectInstallReceipt(script);
    limitInstallerDrain(p);
    p.stdout.on("data", receipt.output).pipe(process.stdout, { end: false });
    p.stderr.on("data", receipt.output).pipe(process.stderr, { end: false });
    p.stdio[3]?.on("data", receipt.report);
    p.stdio[3]?.on("error", receipt.invalidate);
    p.on("error", () => resolve({ code: 1, kind: "launch_failed", advice: "missing" }));
    p.on("close", (code, signal) => resolve(receipt.outcome(code, signal)));
    p.stdin.on("error", () => undefined);
    p.stdin.end(script);
  });
}

interface UpdateState {
  checked_at?: number;
  latest?: string;
  notified_at?: number;
}
const stateFile = (home: string): string => path.join(home, "update-check.json");
function readState(home: string): UpdateState {
  try {
    return JSON.parse(fs.readFileSync(stateFile(home), "utf8")) as UpdateState;
  } catch {
    return {};
  }
}
function writeState(home: string, s: UpdateState): void {
  try {
    if (!fs.existsSync(home)) return;
    fs.writeFileSync(stateFile(home), JSON.stringify(s), { mode: 0o600 });
  } catch {
  }
}

const QUIET = new Set(["mcp", "run", "update", "update-check", "claude", "uninstall", undefined]);

export function updateNotice(o: {
  home: string;
  cmd: string | undefined;
  env?: NodeJS.ProcessEnv;
  now?: number;
  isTty?: boolean;
  err?: (l: string) => void;
  spawnCheck?: () => void;
}): void {
  try {
    const env = o.env ?? process.env;
    if (env.BAOBOO_NO_UPDATE_CHECK || env.CI || QUIET.has(o.cmd)) return;
    if (!fs.existsSync(o.home)) return;
    const now = o.now ?? Date.now();
    const st = readState(o.home);
    const cur = versionInfo().version;
    const tty = o.isTty ?? !!process.stderr.isTTY;
    if (
      tty &&
      st.latest &&
      compareVersions(st.latest, cur) > 0 &&
      now - (st.notified_at ?? 0) > DAY_MS
    ) {
      (o.err ?? ((l) => process.stderr.write(l + "\n")))(
        "A newer Baoboo is available. To install it, run:\n  baoboo update",
      );
      writeState(o.home, { ...st, notified_at: now });
    }
    if (now - (st.checked_at ?? 0) > DAY_MS) {
      writeState(o.home, { ...readState(o.home), checked_at: now });
      (o.spawnCheck ?? (() => spawnDetachedCheck()))();
    }
  } catch {
  }
}

function spawnDetachedCheck(): void {
  const argv1 = process.argv[1];
  if (!argv1) return;
  const p = spawn(process.execPath, [argv1, "update-check"], { detached: true, stdio: "ignore" });
  p.on("error", () => undefined);
  p.unref();
}

export async function updateCheckCommand(o: {
  home: string;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  releaseKeys?: string[];
}): Promise<void> {
  try {
    const base = dlBase(o.env, o.home);
    if (!base) return;
    const latest = await fetchLatest(base, o.fetch ?? fetch, 5000, o.releaseKeys);
    writeState(o.home, { ...readState(o.home), checked_at: Date.now(), latest: latest.version });
  } catch {
  }
}
