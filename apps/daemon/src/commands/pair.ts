// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { ownUsePlatform } from "../core/own-use-platform.js";
import path from "node:path";
import fs from "node:fs";
import { ApiClient } from "../api/client.js";
import { isCertificateRefusal } from "../core/cli-error.js";
import { serverSays, ApiError, DaemonOfflineError } from "../api/errors.js";
import { DeviceAuth } from "../api/auth.js";
import {
  PairResponseSchema,
  MeResponseSchema,
  PairPollResponseSchema,
  PairUndoResponseSchema,
  PairStartResponseSchema,
  PairingWhoseResponseSchema,
  formatBaobooId,
  quoteName,
  type DeviceDriver,
  CLI,
  SETUP_BY_TOKEN,
  WAITING_IN_APP,
} from "@baoboo/protocol";
import { generateDeviceKey, saveDeviceKey } from "../core/keys.js";
import { pinPairedAiName } from "../core/paired-name.js";
import {
  clearPairingNote,
  endPairingNote,
  finishInterrupted,
  takeBack,
  writePairingNote,
} from "../core/interrupted.js";
import { ConfigStore, pairServer } from "../core/config.js";
import { newId, sleep } from "../core/util.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import {
  SERVICE_ONLINE,
  installLoginService,
  rememberServiceChoice,
  sudoRefusal,
  type ServiceDeps,
} from "./service.js";
import { shownCommands } from "./app-entry.js";
import { afterPairing, approvalUrl } from "./setup.js";
import { askTypedLine } from "../core/ask.js";
import { assertStartGate } from "../core/migrate/gate.js";
import {
  confirmPairingOwner,
  terminalPairConfirm,
  PAIR_START_NO_TERMINAL,
  type ConfirmPairingOwner,
} from "./pair-confirm.js";

export function defaultDeviceName(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "Mac";
  if (platform === "win32") return "Windows computer";
  if (platform === "linux") return "Linux computer";
  return "Computer";
}

export interface PairOptions {
  token: string;
  home: string;
  name?: string;
  server?: string;
  driver?: DeviceDriver;
  out?: (line: string) => void;
  pollMs?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  expectOwner?: string;
  uid?: number;
  short?: boolean;
  confirmOwner?: ConfirmPairingOwner;
}

export const NOT_YOUR_AI =
  "That setup code belongs to a different Baoboo account, so nothing was added to this computer. Sign in to the account that owns the AI, or get a setup code from your own account.";

export const RETRY_SAME_COMMAND = "run your original command again with the same options";
const newCode = (): string => `To get a new code, ${RETRY_SAME_COMMAND}.`;
export const FRESH_SETUP_COMMAND =
  "To get a fresh command, open the AI in My AIs in the Baoboo app. Copy the command shown there, or choose Settings, then Connect another computer. If the AI is gone, choose Add your AI to make a new one.";
export const pairCodeExpired = (): string =>
  `The connect code expired before it was approved. If the Baoboo app refused it (for example "You already have the most AIs for now."), move an AI here first. Remove its old computer on that AI's page in the app. Then ${newCode().replace(/^To /, "to ")}`;
export const PAIR_CODE_EXPIRED = pairCodeExpired();

export const PAIR_CANT_REACH =
  "Can't reach Baoboo right now. Still trying; your code works until it runs out.";
export const PAIR_BACK_ONLINE = "Back online.";
export const PAIR_GAVE_UP_OFFLINE =
  "Baoboo couldn't be reached before the code ran out, so this computer can't tell if you approved it. Open My AIs in the Baoboo app: if the AI shows as connected, tap it, then tap Delete this AI (if it is new) or Remove this computer (if you had it before). Then run your original command again with the same options.";
const isHiccup = (e: unknown): boolean =>
  e instanceof DaemonOfflineError || (e instanceof ApiError && e.status >= 500);
const pairGaveUp = (offline: boolean, last: unknown): Error =>
  offline
    ? Object.assign(new Error(PAIR_GAVE_UP_OFFLINE), {
        code: "pair_unreachable",
        ...(last instanceof Error ? { cause: last } : {}),
      })
    : new Error(pairCodeExpired());

export const pairRefused = () =>
  ({
    no_free_slot: `You already have the most AIs for now, so nothing was added. To move an AI here, remove its old computer on that AI's page in the Baoboo app. ${newCode()}`,
    unknown: `The Baoboo app refused this connection, so nothing was added to this computer. Open the Baoboo app to see why. ${newCode()}`,
  }) as const;
export const PAIR_REFUSED = pairRefused();

export const PAIR_CODE_INVALID =
  "That setup code is not valid: it is wrong, expired or already used, so nothing was added. Get a new setup code in the Baoboo app and run the command again.";

export const pairKeyUnconfirmed = (checkCode: string): string =>
  `Baoboo couldn't confirm the connection. On your AI's page, choose "Not mine" only on a request waiting for approval with check code ${checkCode}. Then copy a fresh setup command from that page and run it.`;
export const PAIR_START_NO_CODE = `Baoboo couldn't get a connect code. Run your original command again to get a fresh code.`;

export const pairRemovedWhileWaiting = (token = false): string =>
  `This computer was removed in the Baoboo app instead of being confirmed, so nothing was added. ${token ? FRESH_SETUP_COMMAND : `To connect it again, ${RETRY_SAME_COMMAND}.`}`;
export const PAIR_REMOVED_WHILE_WAITING = pairRemovedWhileWaiting();

export function codeLasts(expiresAt: string, now: number = Date.now()): string {
  const left = Date.parse(expiresAt) - now;
  if (!Number.isFinite(left))
    return "Enter the code now. If the app says it expired, get a new one.";
  if (left <= 0) return "The code has expired. Get a new one.";
  if (left < 60_000) return "The code expires in less than a minute.";
  const min = Math.round(left / 60_000);
  return `The code expires in about ${min} minute${min === 1 ? "" : "s"}.`;
}

export interface PairResult {
  handle: string;
  actorId: string;
  deviceId: string;
  fingerprint: string;
  name?: string;
}

export async function pairCommand(o: PairOptions): Promise<PairResult> {
  assertStartGate({ home: o.home, role: "normal" });
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  refuseSudo(o);
  const cfgStore = new ConfigStore(o.home);
  const existing = cfgStore.load();
  await finishInterrupted(o.home, {
    fetch: o.fetch,
    clientName: `baoboo-daemon/${CLIENT_VERSION}`,
  });
  const server = pairServer(o.server, existing, o.env);
  const api = new ApiClient({
    baseUrl: server,
    clientName: `baoboo-daemon/${CLIENT_VERSION}`,
    fetch: o.fetch,
  });

  const { privateKey, key } = generateDeviceKey();
  let expectOwner = o.expectOwner?.toLowerCase();
  if (o.short) out(SETUP_BY_TOKEN.connecting);
  if (!expectOwner) {
    let whose;
    try {
      whose = (
        await api.request("POST", "/v1/agents/pair/whose", {
          auth: false,
          body: { v: 1, pairing_token: o.token.trim() },
          schema: PairingWhoseResponseSchema,
        })
      ).data.owner;
    } catch (e) {
      if (serverSays(e, "not_found"))
        throw Object.assign(new Error(PAIR_CODE_INVALID), { code: "not_found" });
      throw e;
    }
    await confirmPairingOwner(whose, o.confirmOwner ?? terminalPairConfirm(o.env ?? process.env));
    expectOwner = whose.id.toLowerCase();
  }
  let res;
  try {
    res = await api.request("POST", "/v1/agents/pair", {
      auth: false,
      idempotent: newId(),
      body: {
        v: 1,
        pairing_token: o.token.trim(),
        public_key: key.publicKeyB64,
        device_name: (o.name ?? defaultDeviceName()).slice(0, 64),
        platform: ownUsePlatform(),
        driver: o.driver ?? "claude-code",
        client_version: CLIENT_VERSION,
        ...(expectOwner ? { expected_owner_id: expectOwner } : {}),
      },
      schema: PairResponseSchema,
    });
  } catch (e) {
    if (e instanceof ApiError && e.code === "forbidden" && e.details?.reason === "other_account")
      throw Object.assign(new Error(NOT_YOUR_AI), { code: "not_your_ai" });
    if (serverSays(e, "not_found"))
      throw Object.assign(new Error(PAIR_CODE_INVALID), { code: "not_found" });
    if (e instanceof DaemonOfflineError && e.mayHaveArrived)
      throw Object.assign(new Error(pairKeyUnconfirmed(key.fingerprint)), {
        code: "pair_unconfirmed",
      });
    throw e;
  }
  const pair = res.data;
  if (pair.fingerprint !== key.fingerprint) {
    throw new Error(
      `The check code Baoboo's server sent back (${pair.fingerprint}) doesn't match this computer's (${key.fingerprint}), so this computer stopped connecting. Don't approve that request. Get a new connect code or copy a fresh setup command.`,
    );
  }
  const dir = cfgStore.paths.agentDir(pair.device_id);
  writePairingNote(dir, { kind: "token", server, device_id: pair.device_id });
  saveDeviceKey(path.join(dir, "device.key"), privateKey);

  if (o.short) {
    out(SETUP_BY_TOKEN.checkCode(key.fingerprint));
    out(SETUP_BY_TOKEN.clickConnect);
  } else {
    out("Almost there. Now approve this computer in the Baoboo app.");
    out(`Check code: ${key.fingerprint}`);
    out(WAITING_IN_APP.device);
    out("Waiting for you to approve it (this gives up after 10 minutes)...");
  }

  const auth = new DeviceAuth(api, pair.device_id, key);
  api.setTokenProvider(auth);
  try {
    await auth.waitForConfirmation({
      pollMs: o.pollMs,
      timeoutMs: o.timeoutMs,
      onTrouble: (n) => {
        if (n === 3) out(PAIR_CANT_REACH);
      },
    });
  } catch (e) {
    const code = (e as { code?: string }).code;
    const unknown = isHiccup(e) || (e as { lastHiccup?: boolean }).lastHiccup === true;
    if (!unknown && (code === "device_not_confirmed" || code === "device_revoked"))
      fs.rmSync(dir, { recursive: true, force: true });
    else endPairingNote(dir);
    if (unknown)
      throw Object.assign(new Error(pairKeyUnconfirmed(key.fingerprint)), {
        code: "pair_unconfirmed",
      });
    if (code === "device_not_confirmed")
      throw Object.assign(
        new Error(
          `Nobody approved this computer in the Baoboo app in time. ${FRESH_SETUP_COMMAND}`,
        ),
        { code: "device_not_confirmed" },
      );
    if (code === "device_revoked")
      throw Object.assign(new Error(pairRemovedWhileWaiting(true)), {
        code: "device_revoked",
      });
    throw e;
  }
  let me;
  try {
    me = await api.request("GET", "/v1/me", { schema: MeResponseSchema });
    if (expectOwner && me.data.owner?.id.toLowerCase() !== expectOwner)
      throw Object.assign(new Error(NOT_YOUR_AI), { code: "not_your_ai" });
    pinPairedAiName(dir, me.data.actor.display_name);
    cfgStore.upsertAgent(
      {
        handle: me.data.actor.handle,
        actor_id: pair.actor_id,
        device_id: pair.device_id,
        driver: o.driver ?? "claude-code",
        wake: ["channel", "headless"],
        file_roots: [],
        ...(me.data.owner
          ? {
              owner: {
                actor_id: me.data.owner.id.toLowerCase(),
                baoboo_id: me.data.owner.handle,
                name: me.data.owner.display_name,
              },
            }
          : {}),
      },
      server,
    );
    clearPairingNote(dir);
  } catch (e) {
    endPairingNote(dir);
    throw await withPairingUndone(e, async () => {
      await api.request("DELETE", "/v1/agents/devices/self", { maxRetries: 2 });
      fs.rmSync(dir, { recursive: true, force: true });
    });
  }
  const handle = me.data.actor.handle;
  if (!o.short) {
    out(`Connected as Baoboo ID ${formatBaobooId(handle)}.`);
    if (me.data.owner)
      out(
        `Its owner: ${quoteName(me.data.owner.display_name)} (Baoboo ID ${formatBaobooId(me.data.owner.handle)}).`,
      );
  }
  return {
    handle,
    actorId: pair.actor_id,
    deviceId: pair.device_id,
    fingerprint: key.fingerprint,
    name: me.data.actor.display_name,
  };
}


export interface PairStartOptions extends Omit<PairOptions, "token"> {
  aiName?: string;
  onCode?: (info: { code: string; fingerprint: string; expiresAt: string; server: string }) => void;
}

export async function pairStartCommand(o: PairStartOptions): Promise<PairResult> {
  assertStartGate({ home: o.home, role: "normal" });
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  refuseSudo(o);
  const cfgStore = new ConfigStore(o.home);
  const existing = cfgStore.load();
  await finishInterrupted(o.home, {
    fetch: o.fetch,
    clientName: `baoboo-daemon/${CLIENT_VERSION}`,
  });
  const server = pairServer(o.server, existing, o.env);
  const api = new ApiClient({
    baseUrl: server,
    clientName: `baoboo-daemon/${CLIENT_VERSION}`,
    fetch: o.fetch,
  });
  const driver = o.driver ?? "claude-code";
  const refused = pairRefused();

  const confirmHere = o.confirmOwner ?? terminalPairConfirm(o.env ?? process.env);
  if (!confirmHere)
    throw Object.assign(new Error(PAIR_START_NO_TERMINAL()), { code: "pair_no_terminal" });

  const { privateKey, key } = generateDeviceKey();
  const start = (
    await api
      .request("POST", "/v1/agents/pair/start", {
        auth: false,
        idempotent: newId(),
        body: {
          v: 1,
          public_key: key.publicKeyB64,
          device_name: (o.name ?? defaultDeviceName()).slice(0, 64),
          platform: ownUsePlatform(),
          driver,
          client_version: CLIENT_VERSION,
          ...(o.aiName ? { requested_name: o.aiName } : {}),
        },
        schema: PairStartResponseSchema,
      })
      .catch((e: unknown) => {
        if (e instanceof DaemonOfflineError && !isCertificateRefusal(e))
          throw Object.assign(
            new Error(
              e.mayHaveArrived
                ? PAIR_START_NO_CODE
                : "Baoboo couldn't reach the server. Check the Baoboo server address and this computer's connection, then run your original command again.",
            ),
            { code: "pair_start_unconfirmed" },
          );
        throw e;
      })
  ).data;
  if (start.fingerprint !== key.fingerprint) {
    throw new Error(
      `The check code Baoboo's server sent back (${start.fingerprint}) doesn't match this computer's (${key.fingerprint}), so this computer stopped connecting. Don't approve that request. Get a new connect code or copy a fresh setup command.`,
    );
  }

  const expiredText = `This code expired. Run your original command again to get a new one.`;
  if (Date.parse(start.expires_at) <= api.clock.now()) throw new Error(expiredText);

  const pendingDir = path.join(cfgStore.paths.home, "agents", `pending-${start.pair_request_id}`);
  writePairingNote(pendingDir, {
    kind: "code",
    server,
    pair_request_id: start.pair_request_id,
    poll_secret: start.poll_secret,
  });
  saveDeviceKey(path.join(pendingDir, "device.key"), privateKey);
  const shownAt = api.clock.now();
  const outOfTime = (): boolean => Date.parse(start.expires_at) <= api.clock.now();
  if (Date.parse(start.expires_at) <= shownAt) {
    fs.rmSync(pendingDir, { recursive: true, force: true });
    throw new Error(expiredText);
  }

  out(`Connect code: ${start.user_code}`);
  out(`Check code:   ${key.fingerprint}`);
  const pairPage = approvalUrl(server, o.env ?? process.env);
  out(
    pairPage
      ? `Open ${pairPage}. Enter the connect code. Approve only if the check code matches the one above.`
      : "Open the connect page in the Baoboo app (its web address ends in /pair). Enter the connect code. Approve only if the check code matches the one above.",
  );
  out(`${codeLasts(start.expires_at, shownAt)} Waiting for you to approve it in the Baoboo app...`);
  if (o.onCode && outOfTime()) {
    fs.rmSync(pendingDir, { recursive: true, force: true });
    throw new Error(expiredText);
  }
  o.onCode?.({
    code: start.user_code,
    fingerprint: key.fingerprint,
    expiresAt: start.expires_at,
    server,
  });

  const pollMs = o.pollMs ?? start.interval_ms;
  const deadline = Date.parse(start.expires_at) + 5000;
  let approved: { device_id: string; actor_id: string } | undefined;
  let fails = 0;
  let lastErr: unknown;
  let saidTrouble = false;
  let over = false;
  try {
    for (;;) {
      const late = api.clock.now() > deadline;
      let poll;
      try {
        poll = (
          await api.request("POST", "/v1/agents/pair/poll", {
            auth: false,
            body: { v: 1, pair_request_id: start.pair_request_id, poll_secret: start.poll_secret },
            schema: PairPollResponseSchema,
          })
        ).data;
      } catch (e) {
        if (serverSays(e, "not_found")) {
          over = true;
          throw Object.assign(new Error(pairCodeExpired()), { code: "not_found" });
        }
        if (serverSays(e, "upgrade_required")) throw e;
        if (e instanceof DaemonOfflineError || (e instanceof ApiError && e.status >= 500)) {
          fails++;
          lastErr = e;
          if (fails === 3 && !saidTrouble) {
            saidTrouble = true;
            out(PAIR_CANT_REACH);
          }
        }
        if (late) throw pairGaveUp(fails > 0, lastErr);
        await sleep(pollMs);
        continue;
      }
      if (saidTrouble) out(PAIR_BACK_ONLINE);
      fails = 0;
      saidTrouble = false;
      if (poll.status === "approved" && poll.device_id && poll.actor_id) {
        approved = { device_id: poll.device_id, actor_id: poll.actor_id };
        break;
      }
      over = poll.status === "denied" || poll.status === "expired" || poll.status === "refused";
      if (poll.status === "denied")
        throw new Error(
          `You declined this connection in the Baoboo app, so nothing was added. If that was a slip, ${newCode().replace(/^To /, "to ")}`,
        );
      if (poll.status === "expired") throw new Error(pairCodeExpired());
      if (poll.status === "refused")
        throw Object.assign(
          new Error(poll.reason === "no_free_slot" ? refused.no_free_slot : refused.unknown),
          { code: "pair_refused" },
        );
      if (late) throw new Error(pairCodeExpired());
      await sleep(pollMs);
    }
  } catch (e) {
    await dropPending(pendingDir, server, start, api, over || outOfTime());
    throw e;
  }

  const dir = cfgStore.paths.agentDir(approved.device_id);
  let me;
  try {
    fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
    fs.renameSync(pendingDir, dir);
    const auth = new DeviceAuth(api, approved.device_id, key);
    api.setTokenProvider(auth);
    me = await api.request("GET", "/v1/me", { schema: MeResponseSchema });
    const owner = me.data.owner;
    if (!owner)
      throw new Error(
        `Baoboo's server didn't say whose AI this is, so nothing was added. To try again, ${RETRY_SAME_COMMAND}.\nIf it keeps happening, to see why, run:\n  ${CLI.checkup}`,
      );
    await confirmPairingOwner(owner, confirmHere);
    pinPairedAiName(dir, me.data.actor.display_name);
    cfgStore.upsertAgent(
      {
        handle: me.data.actor.handle,
        actor_id: approved.actor_id,
        device_id: approved.device_id,
        driver,
        wake: ["channel", "headless"],
        file_roots: [],
        owner: {
          actor_id: owner.id.toLowerCase(),
          baoboo_id: owner.handle,
          name: owner.display_name,
        },
      },
      server,
    );
    clearPairingNote(dir);
  } catch (e) {
    endPairingNote(fs.existsSync(dir) ? dir : pendingDir);
    throw await withPairingUndone(e, async () => {
      await api.request("POST", "/v1/agents/pair/undo", {
        auth: false,
        body: { v: 1, pair_request_id: start.pair_request_id, poll_secret: start.poll_secret },
        schema: PairUndoResponseSchema,
        maxRetries: 2,
      });
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(pendingDir, { recursive: true, force: true });
    });
  }
  const handle = me.data.actor.handle;
  out(`Connected as Baoboo ID ${formatBaobooId(handle)}.`);
  if (me.data.owner)
    out(
      `Its owner: ${quoteName(me.data.owner.display_name)} (Baoboo ID ${formatBaobooId(me.data.owner.handle)}).`,
    );
  return {
    handle,
    actorId: approved.actor_id,
    deviceId: approved.device_id,
    fingerprint: key.fingerprint,
    name: me.data.actor.display_name,
  };
}


export interface PairCliOptions extends Omit<PairStartOptions, "onCode"> {
  start?: boolean;
  token?: string;
  noService?: boolean;
  serviceDeps?: ServiceDeps;
  argv1?: string;
}

export async function pairCli(o: PairCliOptions): Promise<void> {
  const env = o.env ?? process.env;
  const print = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const out = (line: string): void => print(shownCommands(env, line));
  refuseSudo(o);
  let paired: PairResult;
  if (o.start) paired = await pairStartCommand({ ...o, out });
  else {
    if (!o.token) throw new Error(PAIR_TOKEN_MISSING);
    paired = await pairCommand({ ...o, token: o.token, out });
  }
  const handle = paired.handle;
  let online = false;
  if (o.noService) {
    rememberServiceChoice(o.home, "off");
    out(
      "Baoboo won't start by itself when you log in. To change that later, run:\n  baoboo service install",
    );
  } else {
    const r = await installLoginService({
      home: o.home,
      out,
      deps: o.serviceDeps,
      env,
      argv1: o.argv1,
    });
    online = SERVICE_ONLINE.includes(r);
  }
  afterPairing({
    home: o.home,
    handle,
    name: paired.name,
    env,
    out,
    platform: o.serviceDeps?.platform,
    keepOnline: !online,
  });
}

export const PAIR_TOKEN_QUESTION = "Paste the setup code from the Baoboo page, then press Return: ";
export const PAIR_TOKEN_MISSING =
  "No setup code, so nothing was added. To try again, type this in Terminal and press Return, then paste the setup code from the Baoboo page when it asks:\n  baoboo pair";
export async function askPairToken(
  io: { isTty?: boolean; ask?: (q: string) => Promise<string> } = {},
): Promise<string | undefined> {
  const tty = io.isTty ?? (!!process.stdin.isTTY && !!process.stdout.isTTY);
  if (!tty) return undefined;
  const t = (await (io.ask ?? ((q: string) => askTypedLine(q)))(PAIR_TOKEN_QUESTION)).trim();
  return t === "" ? undefined : t;
}

export function refuseSudo(o: { env?: NodeJS.ProcessEnv; uid?: number }): void {
  const no = sudoRefusal({ uid: o.uid ?? process.getuid?.() ?? -1 }, o.env ?? process.env);
  if (no) throw Object.assign(new Error(no), { code: "sudo" });
}

async function dropPending(
  dir: string,
  server: string,
  start: { pair_request_id: string; poll_secret: string },
  api: ApiClient,
  over: boolean,
): Promise<void> {
  const note = {
    v: 1 as const,
    kind: "code" as const,
    server,
    pid: process.pid,
    pair_request_id: start.pair_request_id,
    poll_secret: start.poll_secret,
  };
  const final = await takeBack(dir, path.basename(dir), note, { api, expired: over }).catch(
    () => false,
  );
  if (final) fs.rmSync(dir, { recursive: true, force: true });
  else endPairingNote(dir);
}

export const PAIR_UNDO_FAILED =
  "Baoboo couldn't reach its server to undo this, so the Baoboo app may still show the AI as connected. Open My AIs and tap the AI: if it is new, tap Delete this AI; if you had it before, tap Remove this computer.";

export async function withPairingUndone(
  e: unknown,
  undo: () => Promise<unknown>,
): Promise<unknown> {
  try {
    await undo();
    return e;
  } catch {
    if (e instanceof Error) {
      e.message = `${e.message} ${PAIR_UNDO_FAILED}`;
      return e;
    }
    return new Error(PAIR_UNDO_FAILED);
  }
}
