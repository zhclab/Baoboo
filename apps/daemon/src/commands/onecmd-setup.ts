// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MeResponseSchema,
  OnecmdAskHoldSchema,
  OnecmdProposalSchema,
  type OnecmdAskHold,
  type OnecmdCommit,
  type OnecmdProposal,
  type OnecmdStop,
} from "@baoboo/protocol";
import { ApiClient } from "../api/client.js";
import { DeviceAuth } from "../api/auth.js";
import { serverSays } from "../api/errors.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { ConfigStore, type AgentConfig } from "../core/config.js";
import { ContextPool } from "../core/identity-io.js";
import { aiLabel, effectiveSource, sourceClaims } from "../core/identity.js";
import { clearPairingNote, finishInterrupted, writePairingNote } from "../core/interrupted.js";
import { loadDeviceKey } from "../core/keys.js";
import { askForkIdsOf } from "../core/local-leftovers.js";
import { pairedAiName, pinPairedAiName } from "../core/paired-name.js";
import type { ProcInfo } from "../core/proc.js";
import { Store } from "../core/store.js";
import { newId } from "../core/util.js";
import {
  assertConversationKnown,
  describeClaudeConversation,
  sanitizeLabel,
} from "../session-bind/bind-tools.js";
import { BindStore, type BindingRecord } from "../session-bind/bind-store.js";
import { defaultClaudeDir } from "../session-bind/claude-host.js";
import { isUnsafeWorkdir } from "../session-bind/workdir.js";
import { claimsFor } from "../core/session-claims.js";
import { maskSecrets } from "../tasks/secret-mask.js";
import { cliIdentity } from "./bind.js";
import { onecmdKeyFile, type OnecmdAsked } from "./onecmd-state.js";
import { defaultDeviceName, withPairingUndone } from "./pair.js";

export class OnecmdRefusal extends Error {
  constructor(
    readonly stop: OnecmdStop,
    message: string,
  ) {
    super(message);
  }
}

const NEW_CONVERSATION =
  "Tell the owner to open a new Claude Code conversation in the project they want to share, press Copy again on the Baoboo Add page, and paste the new line there.";

const unreadable = (): OnecmdRefusal =>
  new OnecmdRefusal(
    "stopped",
    "Baoboo could not read its own records on this Mac, so it cannot tell who is speaking here. Run `baoboo doctor` and follow what it says, then run the line again.",
  );

export interface ConversationDeps {
  home: string;
  env: NodeJS.ProcessEnv;
  cwd?: string;
  claudeDir?: string;
  platform?: NodeJS.Platform;
  proc?: (pid: number) => ProcInfo;
  startedInsideClaude?: (pid: number) => boolean | undefined;
}

export interface OnecmdConversation {
  record: BindingRecord;
  permissionMode: string | null;
  sharedAs?: AgentConfig;
}

export async function conversationForOnecmd(o: ConversationDeps): Promise<OnecmdConversation> {
  const { env } = o;
  const claudeDir = o.claudeDir ?? defaultClaudeDir(env);
  const pool = new ContextPool(o.home, env, "setup");
  try {
    const id = await cliIdentity(pool, env, {
      claudeDir,
      ...(o.proc ? { proc: o.proc } : {}),
      ...(o.startedInsideClaude ? { startedInsideClaude: o.startedInsideClaude } : {}),
    });
    const desktop = !!id.desktop;
    if (!env.CLAUDE_CODE_SESSION_ID)
      throw new OnecmdRefusal(
        "no_conversation",
        "This command was not run by Claude Code inside a conversation, so there is nothing to connect. Tell the owner to paste the line from the Baoboo Add page into Claude Code in Terminal, or to use the Terminal command on that page.",
      );
    if (id.doubt === "headless_run")
      throw new OnecmdRefusal(
        "no_conversation",
        "This Claude was started with claude -p: it answers once and closes, so friends could never reach it. Tell the owner to start Claude Code in Terminal inside the project they want to share, press Copy again on the Baoboo Add page, and paste the new line there.",
      );
    try {
      assertConversationKnown(id, desktop, env);
    } catch (e) {
      throw known(e);
    }
    const sid =
      (desktop ? undefined : id.session?.sessionId) ?? (env.CLAUDE_CODE_SESSION_ID as string);
    let sources;
    try {
      sources = id.sources?.() ?? [];
    } catch {
      throw unreadable();
    }
    let found;
    try {
      found = describeClaudeConversation(id, {
        env,
        claudeDir,
        platform: o.platform ?? process.platform,
        desktop,
        sid,
        ...(o.cwd ? { cwd: o.cwd } : {}),
        ...(o.proc ? { procInfo: o.proc } : {}),
      });
    } catch (e) {
      throw known(e);
    }
    const { b } = found;
    const held = sourceClaims(sources, b.host, b.nativeSessionId)[0];
    const sharedAs =
      held && held.how !== "pending" && held.how !== "doubt" && held.how !== "disagree"
        ? held.agent
        : undefined;
    if (held && !sharedAs)
      throw new OnecmdRefusal(
        "conversation_taken",
        `This conversation already belongs to ${aiLabel(held.agent)} in Baoboo, or a share request for it is open. ${NEW_CONVERSATION}`,
      );
    if (desktop && !sharedAs && sources.length > 0)
      throw new OnecmdRefusal(
        "several_ais",
        "This Mac already has a Baoboo AI, so this one needs Claude Code in Terminal. Tell the owner to start Claude Code in Terminal in this project and paste the line there.",
      );
    for (const s of sources) {
      const forks = askForkIdsOf(new ConfigStore(o.home).paths.agentDir(s.agent.device_id));
      if (forks.unreadable) throw unreadable();
      if (
        forks.ids.includes(b.nativeSessionId) ||
        new BindStore(pool.get(s.agent).store).openFor(b.nativeSessionId)
      )
        throw new OnecmdRefusal(
          "conversation_taken",
          `Baoboo itself uses this conversation to answer messages, so nobody can connect a Mac from here. ${NEW_CONVERSATION}`,
        );
    }
    if (isUnsafeWorkdir(b.workdir))
      throw new OnecmdRefusal(
        "folder_home",
        "This conversation runs in the owner's home folder, and Baoboo shares project folders only. Tell the owner to start Claude Code inside one project folder, press Copy again on the Baoboo Add page, and paste the new line there.",
      );
    const folder = clean(path.basename(b.workdir), 100) ?? "project";
    return {
      record: {
        ...b,
        confirmed: false,
        aiName: undefined,
        options: { instructions: true },
        restore: {},
        label: clean(found.label ?? undefined, 80) ?? folder.slice(0, 80),
      },
      permissionMode: found.permissionMode,
      ...(sharedAs ? { sharedAs } : {}),
    };
  } finally {
    pool.closeAll();
  }
}

const clean = (s: string | undefined, max: number): string | undefined => {
  const t = sanitizeLabel(s === undefined ? undefined : maskSecrets(s).text)?.replace(
    /[\\/]/g,
    " ",
  );
  return t?.slice(0, max).trim() || undefined;
};

function known(e: unknown): Error {
  const code = (e as { code?: string }).code;
  const message = e instanceof Error ? e.message : String(e);
  if (code === "unsupported") return new OnecmdRefusal("app_not_ready", message);
  if (code === "registry_unavailable" || code === "precondition_failed")
    return new OnecmdRefusal(
      "no_conversation",
      `Baoboo could not find this conversation in Claude Code. ${NEW_CONVERSATION}`,
    );
  return e instanceof Error ? e : new Error(message);
}

export const onecmdAskHold = (code: string | undefined): OnecmdAskHold | undefined =>
  code === undefined
    ? undefined
    : (OnecmdAskHoldSchema.options as readonly string[]).includes(code)
      ? (code as OnecmdAskHold)
      : "folder_not_listable";

export function proposalFor(
  c: OnecmdConversation,
  publicKey: string,
  askHold?: OnecmdAskHold,
): OnecmdProposal {
  const thread = JSON.stringify([
    "baoboo/onecmd/thread/v1",
    c.record.host,
    c.record.nativeSessionId,
    crypto.randomBytes(32).toString("base64url"),
  ]);
  return OnecmdProposalSchema.parse({
    requestId: newId(),
    publicKey,
    computerName: defaultDeviceName(),
    host: c.record.host,
    label: c.record.label,
    folder: clean(path.basename(c.record.workdir), 100) ?? "project",
    permissionMode: c.permissionMode,
    clientVersion: CLIENT_VERSION,
    threadCommitment: crypto.createHash("sha256").update(thread).digest("hex"),
    ...(askHold ? { askHold } : {}),
  });
}

export async function adoptOnecmd(o: {
  home: string;
  state: OnecmdAsked;
  commit: OnecmdCommit;
  fetch?: typeof fetch;
}): Promise<AgentConfig> {
  const { home, state, commit } = o;
  const stage = state.stage;
  if (!stage) throw new Error("Baoboo lost what it had written down about this conversation.");
  const config = new ConfigStore(home);
  const kept = config.load().agents.find((a) => a.device_id === commit.deviceId);
  const clientName = `baoboo-daemon/${CLIENT_VERSION}`;
  const dir = config.paths.agentDir(commit.deviceId);
  if (!kept)
    writePairingNote(dir, { kind: "token", server: state.server, device_id: commit.deviceId });
  const keyFile = path.join(dir, "device.key");
  const key = loadDeviceKey(onecmdKeyFile(home, state.ticket));
  if (!fs.existsSync(keyFile)) {
    fs.copyFileSync(onecmdKeyFile(home, state.ticket), keyFile, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(keyFile, 0o600);
  } else if (loadDeviceKey(keyFile).publicKeyB64 !== key.publicKeyB64)
    throw new Error("Another key is already kept on this Mac for this connection.");
  const actor = commit.actorId.toLowerCase();
  const session = { host: stage.record.host, sessionId: stage.record.nativeSessionId };
  let agent = kept;
  if (!agent) {
    await finishInterrupted(home, { fetch: o.fetch, clientName });
    const api = new ApiClient({ baseUrl: state.server, clientName, fetch: o.fetch });
    api.setTokenProvider(new DeviceAuth(api, commit.deviceId, key));
    try {
      const me = (await api.request("GET", "/v1/me", { schema: MeResponseSchema })).data;
      const owner = me.owner;
      if (
        me.actor.id.toLowerCase() !== actor ||
        owner?.id.toLowerCase() !== state.context.owner.id.toLowerCase()
      )
        throw Object.assign(new Error("Baoboo named another account."), { code: "not_your_ai" });
      pinPairedAiName(dir, me.actor.display_name);
      const store = new Store(path.join(dir, "store.db"));
      try {
        new BindStore(store).setPending({
          ...stage.record,
          requestId: commit.requestId,
          requestedAt: commit.boundAt,
        });
      } finally {
        store.close();
      }
      agent = {
        handle: me.actor.handle,
        actor_id: commit.actorId,
        device_id: commit.deviceId,
        driver: "claude-code",
        wake: ["channel", "headless"],
        file_roots: [],
        owner: {
          actor_id: owner.id.toLowerCase(),
          baoboo_id: owner.handle,
          name: owner.display_name,
        },
      };
      config.upsertAgent(agent, state.server);
    } catch (e) {
      if (!serverSays(e, "device_revoked", "unauthorized") && !isFinal(e)) throw e;
      throw await withPairingUndone(e, async () => {
        if (isFinal(e)) await api.request("DELETE", "/v1/agents/devices/self", { maxRetries: 2 });
        fs.rmSync(dir, { recursive: true, force: true });
      });
    }
    clearPairingNote(dir);
  }
  const pool = new ContextPool(home, process.env, "setup");
  try {
    const { sources } = await cliIdentity(pool, {});
    const claims = claimsFor(home, { claudeDir: stage.record.hostDir });
    const r = await claims.whenLocked(() => {
      for (const s of sources?.() ?? []) {
        const eff = effectiveSource(s);
        if (eff && typeof eff !== "string") claims.adopt(s.agent.actor_id.toLowerCase(), eff);
      }
      return claims.reserve(actor, session, stage.record.pid);
    });
    if (!r.ok)
      throw new OnecmdRefusal(
        "conversation_taken",
        `This conversation became another AI's in the meantime, so it is not shared from here. ${NEW_CONVERSATION}`,
      );
  } finally {
    pool.closeAll();
  }
  return agent;
}

const isFinal = (e: unknown): boolean => (e as { code?: string }).code === "not_your_ai";

export function connectedAiName(home: string, deviceId: string): string | undefined {
  let store: Store | undefined;
  try {
    store = new Store(path.join(new ConfigStore(home).paths.agentDir(deviceId), "store.db"));
    return pairedAiName(store);
  } catch {
    return undefined;
  } finally {
    store?.close();
  }
}

export function shareIsLive(home: string, deviceId: string, sessionId: string): boolean {
  const file = path.join(new ConfigStore(home).paths.agentDir(deviceId), "store.db");
  if (!fs.existsSync(file)) return false;
  let store: Store | undefined;
  try {
    store = new Store(file);
    const b = new BindStore(store).getBinding();
    return b?.confirmed === true && b.nativeSessionId === sessionId;
  } catch {
    return false;
  } finally {
    store?.close();
  }
}
