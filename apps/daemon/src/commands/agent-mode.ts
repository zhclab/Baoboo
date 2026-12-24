// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import {
  formatBaobooId,
  onecmdTarget,
  OnecmdTicketSchema,
  quoteName,
  SETUP_SAID_NEXT_STEP_EXIT,
  type OnecmdStop,
} from "@baoboo/protocol";
import { ApiClient } from "../api/client.js";
import { DaemonOfflineError, serverSays } from "../api/errors.js";
import { CLIENT_VERSION } from "../core/agent-context.js";
import { ConfigStore, pairServer, type AgentConfig } from "../core/config.js";
import { hostContext } from "../core/host-paths.js";
import { aiLabel } from "../core/identity.js";
import { generateDeviceKey, loadDeviceKey, type DeviceKey } from "../core/keys.js";
import { isOwnUseOnly } from "../core/linux-limit.js";
import { assertStartGate } from "../core/migrate/gate.js";
import { errorMessage } from "../core/util.js";
import { macFolderNote } from "../tasks/mac-folder-note.js";
import { versionInfo } from "../version.js";
import { shownCommands } from "./app-entry.js";
import { MIN_NODE_MAJOR } from "./doctor.js";
import {
  readinessDecision,
  readinessGuidance,
  INCONCLUSIVE,
  type ReadinessObservation,
  type ServiceRefusal,
  type SetupMode,
} from "./install-readiness.js";
import {
  adoptOnecmd,
  connectedAiName,
  conversationForOnecmd,
  OnecmdRefusal,
  onecmdAskHold,
  proposalFor,
  shareIsLive,
  type ConversationDeps,
} from "./onecmd-setup.js";
import {
  onecmdHttpTransport,
  readOnecmdHostContext,
  readOnecmdResultLocally,
  stageOnecmdLocally,
} from "./onecmd-stage.js";
import {
  clearOnecmdState,
  isAsked,
  keptOnecmdState,
  onecmdKeyFile,
  readOnecmdState,
  saveOnecmdState,
  startOnecmdState,
  type OnecmdAsked,
  type OnecmdState,
} from "./onecmd-state.js";
import type { PairingOwnerName } from "./pair-confirm.js";
import { refuseSudo } from "./pair.js";
import { rememberServiceChoice } from "./service.js";
import { pairingWait, realSetupDeps, type SetupDeps } from "./setup.js";
import { stepLine, type AgentStatus, type AgentStep } from "./step-line.js";

const CLAUDE_CODE_MISSING = (again: string): string =>
  `Baoboo needs the Claude Code program (the Claude app alone is not enough), and this Mac has none. Ask the owner if you may install it; on yes, run \`curl -fsSL https://claude.ai/install.sh | bash\`, then run ${again} again.`;

export const AGENT_WORDS = {
  tokenBad:
    "The setup line is incomplete. Tell the owner to press Copy again on the Baoboo Add page and give you the new line.",
  tokenVoid:
    "The setup line has run out or was already used. Tell the owner to press Copy again on the Baoboo Add page and give you the new line.",
  noPending:
    "No setup line is waiting on this Mac. Tell the owner to press Copy on the Baoboo Add page and give you the new line.",
  canceled:
    "The owner canceled this on the Baoboo page, so nothing was connected. If they still want to connect, tell them to press Copy again there and give you the new line.",
  saidNo:
    "Nothing was connected. Tell the owner to sign in to their own Baoboo account, press Copy on its Add page, and give you that line.",
  mismatch:
    "The Baoboo ID given is not the account this setup line belongs to, so nothing was connected. If you mistyped it, run the command again with the ID from the owner_check line. If the owner says the account is not theirs, run `baoboo setup --agent --confirm-owner no`.",
  nodeOld:
    "The Node.js on this Mac is too old for Baoboo. Tell the owner to install a new one from https://nodejs.org, then run the line again.",
  notMac:
    "This one-line setup works on a Mac only for now. Tell the owner to use the Terminal command on the Baoboo Add page.",
  tooOld:
    "This copy of Baoboo is too old to connect. Tell the owner to press Copy again on the Baoboo Add page and give you the new line; it installs the current one.",
  revoked:
    "The owner took this connection back in Baoboo, so nothing is connected. If they still want to connect, tell them to press Copy again on the Baoboo Add page and give you the new line.",
} as const;

const idDigits = (s: string): string => s.replace(/[^0-9A-Za-z]/g, "").toLowerCase();
export const sameBaobooId = (given: string, handle: string): boolean =>
  idDigits(given).length > 0 && idDigits(given) === idDigits(handle);

const CONFIRM_CMD = (id: string): string => `baoboo setup --agent --confirm-owner ${id}`;
const sameCommand = (s: OnecmdAsked): string => CONFIRM_CMD(idDigits(s.context.owner.handle));

export function ownerCheckLine(owner: PairingOwnerName, env: NodeJS.ProcessEnv): string {
  const id = formatBaobooId(owner.handle);
  return shownCommands(
    env,
    stepLine(
      "owner_check",
      "need",
      "owner_unconfirmed",
      `This will connect this Mac to the Baoboo account ${quoteName(owner.display_name)} (Baoboo ID ${id}). Ask the owner in this conversation, and wait for their answer: "Is this your Baoboo account: ${quoteName(owner.display_name)}, Baoboo ID ${id}?" Only if they say yes, run \`${CONFIRM_CMD(idDigits(owner.handle))}\`. If they say no, run \`${CONFIRM_CMD("no")}\`.`,
    ),
  );
}

export interface AgentSetupOptions extends Omit<ConversationDeps, "env" | "platform"> {
  token?: string;
  confirmOwner?: string;
  noService?: boolean;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
  deps?: SetupDeps;
  fetch?: typeof fetch;
  uid?: number;
  waitMs?: number;
  liveMs?: number;
  pollMs?: number;
}

const loginBy = (d: SetupDeps): boolean => d.platform === "darwin";
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

class Said extends Error {
  constructor(
    readonly step: AgentStep,
    readonly status: AgentStatus,
    readonly code: string,
    sentence: string,
  ) {
    super(sentence);
  }
}

export async function agentSetupCommand(o: AgentSetupOptions): Promise<number> {
  const env = o.env ?? process.env;
  const print = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  let failed = false;
  const line = (step: AgentStep, status: AgentStatus, code: string, s: string): void => {
    if (status === "fail") failed = true;
    print(shownCommands(env, stepLine(step, status, code, s)));
  };
  try {
    await run({ ...o, env }, line);
  } catch (e) {
    if (!(e instanceof Said)) throw e;
    line(e.step, e.status, e.code, e.message);
  }
  return failed ? SETUP_SAID_NEXT_STEP_EXIT : 0;
}

type Line = (step: AgentStep, status: AgentStatus, code: string, s: string) => void;
type Run = AgentSetupOptions & { env: NodeJS.ProcessEnv };

const transportFor = (o: Run, server: string, key: DeviceKey) =>
  onecmdHttpTransport(
    new ApiClient({
      baseUrl: server,
      clientName: `baoboo-daemon/${CLIENT_VERSION}`,
      fetch: o.fetch,
    }),
    key,
  );

const keptKey = (home: string, ticket: string): DeviceKey =>
  loadDeviceKey(onecmdKeyFile(home, ticket));

async function run(o: Run, line: Line): Promise<void> {
  const { home, env } = o;
  const d = o.deps ?? realSetupDeps(env);
  assertStartGate({ home, role: "normal" });
  refuseSudo({ env, ...(o.uid === undefined ? {} : { uid: o.uid }) });

  if (o.token !== undefined) {
    const ticket = o.token.trim();
    if (!OnecmdTicketSchema.safeParse(ticket).success)
      throw new Said("pair", "fail", "token_bad", AGENT_WORDS.tokenBad);
    const same = readOnecmdState(home, ticket);
    if (same?.stage && isAsked(same)) return finish(o, d, same, line);
    return begin(o, d, ticket, same, line);
  }
  const kept = keptOnecmdState(home, env.CLAUDE_CODE_SESSION_ID);
  if (!kept || !isAsked(kept)) {
    const c = o.confirmOwner === undefined ? undefined : await conversation(o);
    if (c?.sharedAs) return void line("share", "ok", "already", ALREADY);
    throw new Said("pair", "fail", "no_pending", AGENT_WORDS.noPending);
  }
  const answer = o.confirmOwner;
  if (answer !== undefined && idDigits(answer) === "no" && !kept.adopted) {
    await stop(o, kept, keptKey(home, kept.ticket), "owner_said_no");
    clearOnecmdState(home, kept.ticket);
    throw new Said("owner_check", "fail", "owner_said_no", AGENT_WORDS.saidNo);
  }
  if (answer !== undefined && !sameBaobooId(answer, kept.context.owner.handle))
    throw new Said("owner_check", "fail", "owner_mismatch", AGENT_WORDS.mismatch);
  if (kept.stage) return finish(o, d, kept, line);
  if (answer === undefined) return askOwner(kept);
  return putForward(o, kept, line);
}

const ALREADY = "This conversation is already shared in Baoboo. Nothing else is needed.";

function askOwner(s: OnecmdAsked): never {
  const l = ownerCheckLine(s.context.owner, {}).split(" ");
  throw new Said("owner_check", "need", "owner_unconfirmed", l.slice(4).join(" "));
}

async function stop(
  o: Run,
  l: Pick<OnecmdState, "server" | "ticket">,
  key: DeviceKey,
  code: OnecmdStop,
): Promise<void> {
  await transportFor(o, l.server, key)
    .stop(l.ticket, code)
    .catch(() => undefined);
}

const conversation = async (o: Run, stopped?: (code: OnecmdStop) => Promise<void>) => {
  try {
    return await conversationForOnecmd({ ...o, platform: o.deps?.platform });
  } catch (e) {
    if (!(e instanceof OnecmdRefusal)) throw e;
    await stopped?.(e.stop);
    throw new Said("share", "fail", e.stop, e.message);
  }
};

function callFailed(e: unknown, again: string, home: string, ticket: string): Said {
  const code = (e as { code?: string }).code;
  if (code === "not_found" || code === "conflict") {
    clearOnecmdState(home, ticket);
    return new Said("pair", "fail", "token_void", AGENT_WORDS.tokenVoid);
  }
  if (code === "forbidden" || code === "not_your_ai")
    return new Said("owner_check", "fail", "owner_mismatch", AGENT_WORDS.mismatch);
  if (code === "rate_limited")
    return new Said("pair", "fail", "rate_limited", `${pairingWait(e)} Then run ${again} again.`);
  if (code === "upgrade_required") return new Said("pair", "fail", "too_old", AGENT_WORDS.tooOld);
  if (e instanceof DaemonOfflineError)
    return new Said(
      "pair",
      "fail",
      "offline",
      `Baoboo could not be reached from this Mac. Check the internet connection, then run ${again} again.`,
    );
  return new Said(
    "pair",
    "fail",
    "pair_failed",
    `Setup did not finish (${errorMessage(e)}). Run ${again} again; if it repeats, tell the owner to press Copy again on the Baoboo Add page and give you the new line.`,
  );
}

async function begin(
  o: Run,
  d: SetupDeps,
  ticket: string,
  same: OnecmdState | undefined,
  line: Line,
): Promise<void> {
  const server = pairServer(undefined, new ConfigStore(o.home).load(), o.env);
  const say = (code: OnecmdStop) =>
    stop(o, { server, ticket }, same ? keptKey(o.home, ticket) : generateDeviceKey().key, code);
  const refuse = async (code: string, sentence: string): Promise<never> => {
    await say("app_not_ready");
    throw new Said("pair", "fail", code, sentence);
  };
  if (d.platform !== "darwin") await refuse("not_a_mac", AGENT_WORDS.notMac);
  if (Number.parseInt(d.nodeVersion.split(".")[0] ?? "0", 10) < MIN_NODE_MAJOR)
    await refuse("node_old", AGENT_WORDS.nodeOld);
  if (d.claudeProgramFound && !d.claudeProgramFound({}))
    await refuse("claude_missing", CLAUDE_CODE_MISSING("the line from the Baoboo page"));
  const c = await conversation(o, say);
  if (c.sharedAs) {
    await say("conversation_taken");
    return void line("share", "ok", "already", ALREADY);
  }
  const now = readOnecmdState(o.home, ticket);
  if (now?.stage && isAsked(now)) return finish(o, d, now, line);
  const state: OnecmdState = {
    v: 1,
    ticket,
    server,
    noService: o.noService === true,
    conversation: o.env.CLAUDE_CODE_SESSION_ID || undefined,
    startedAt: now?.startedAt ?? Date.now(),
  };
  if (!now) startOnecmdState(o.home, state);
  let context;
  try {
    context = await readOnecmdHostContext(ticket, transportFor(o, server, keptKey(o.home, ticket)));
  } catch (e) {
    const later = readOnecmdState(o.home, ticket);
    if (later?.stage && isAsked(later)) return finish(o, d, later, line);
    throw callFailed(e, "the line from the Baoboo page", o.home, ticket);
  }
  const later = readOnecmdState(o.home, ticket);
  if (later?.stage && isAsked(later)) return finish(o, d, later, line);
  if (!later) throw new Said("pair", "fail", "token_void", AGENT_WORDS.tokenVoid);
  const asked = { ...later, ...state, context };
  saveOnecmdState(o.home, asked);
  return askOwner(asked);
}

async function putForward(o: Run, state: OnecmdAsked, line: Line): Promise<void> {
  const key = keptKey(o.home, state.ticket);
  const c = await conversation(o, (code) => stop(o, state, key, code));
  if (c.sharedAs) {
    clearOnecmdState(o.home, state.ticket);
    return void line("share", "ok", "already", ALREADY);
  }
  const hold = (o.deps ?? realSetupDeps(o.env)).projectHold?.(c.record.workdir, o.home);
  const proposal = proposalFor(c, key.publicKeyB64, onecmdAskHold(hold));
  line("owner_check", "ok", "confirmed", "The owner confirmed the account in the conversation.");
  await askClick(o, state, { proposal, record: c.record }, line);
}

async function askClick(
  o: Run,
  state: OnecmdAsked,
  s: Pick<Stage, "proposal" | "record">,
  line: Line,
): Promise<void> {
  const staged = await send(o, state, s);
  const holds = (o.deps ?? realSetupDeps(o.env)).projectNote?.(s.record.workdir, o.home);
  const mac = macFolderNote(s.record.workdir, { userHome: hostContext().home });
  line(
    "share",
    "need",
    "owner_click",
    `Tell the owner: "Go back to the Baoboo page. If it shows the code ${staged.checkCode}, click Share there."${[holds, mac].flatMap((n) => (n ? [` Also tell them: "${n}"`] : [])).join("")} Then run \`${sameCommand(state)}\` again right away, without waiting for a reply: it waits for the click.`,
  );
}

type Stage = NonNullable<OnecmdState["stage"]>;

async function send(
  o: Run,
  state: OnecmdAsked,
  s: Pick<Stage, "proposal" | "record">,
): Promise<Stage & { checkCode: string }> {
  const key = keptKey(o.home, state.ticket);
  let target: Stage["target"] | undefined;
  const once = async (proposal: Stage["proposal"]) => {
    const got = await stageOnecmdLocally({
      ticket: state.ticket,
      locallyConfirmedOwnerId: state.context.owner.id,
      proposal,
      transport: transportFor(o, state.server, key),
      persistPinnedLocalThread: async (r, p) => {
        target = onecmdTarget(r, p);
        state.context.reservation = r;
        state.stage = { proposal: p, record: s.record, target };
        saveOnecmdState(o.home, state);
      },
      signLocal: async (m) => key.sign(m),
    });
    const stage = { proposal, record: s.record, ...got };
    state.stage = stage;
    saveOnecmdState(o.home, state);
    return stage;
  };
  try {
    try {
      return await once(s.proposal);
    } catch (e) {
      if (!s.proposal.askHold || !serverSays(e, "validation_failed")) throw e;
      const older = { ...s.proposal };
      delete older.askHold;
      return await once(older);
    }
  } catch (e) {
    throw callFailed(e, `\`${sameCommand(state)}\``, o.home, state.ticket);
  }
}

async function finish(o: Run, d: SetupDeps, state: OnecmdAsked, line: Line): Promise<void> {
  const same = sameCommand(state);
  const stage = state.stage!;
  if (!stage.checkCode) return askClick(o, state, stage, line);
  let agent: AgentConfig | undefined;
  if (state.adopted) {
    agent = new ConfigStore(o.home)
      .load()
      .agents.find((a) => a.device_id === stage.target.deviceId);
    if (!agent) {
      clearOnecmdState(o.home, state.ticket);
      throw new Said("pair", "fail", "no_pending", AGENT_WORDS.noPending);
    }
  } else {
    const commit = await click(o, state, same);
    try {
      agent = await adoptOnecmd({ home: o.home, state, commit, fetch: o.fetch });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (e instanceof OnecmdRefusal) {
        clearOnecmdState(o.home, state.ticket);
        throw new Said("share", "fail", e.stop, e.message);
      }
      if (code === "device_revoked" || code === "unauthorized" || code === "not_your_ai") {
        clearOnecmdState(o.home, state.ticket);
        throw new Said("pair", "fail", "taken_back", AGENT_WORDS.revoked);
      }
      throw callFailedKeep(e, same);
    }
    state.adopted = true;
    saveOnecmdState(o.home, state);
  }
  await acknowledge(o, state);
  const name = connectedAiName(o.home, agent.device_id);
  const id = aiLabel(agent);
  line(
    "pair",
    "ok",
    "paired",
    `This Mac is connected as ${name ? `${quoteName(name)} (${id})` : id}.`,
  );
  if (!(await localSteps(o, d, state, agent, same, line))) return;

  const end = Date.now() + (o.liveMs ?? 15_000);
  for (;;) {
    if (shareIsLive(o.home, agent.device_id, stage.record.nativeSessionId)) break;
    if (Date.now() >= end)
      throw new Said(
        "share",
        "need",
        "not_live",
        `The owner shared this conversation, but the Baoboo program on this Mac has not picked it up yet. Do what the service line above says (if Baoboo was started by hand, stop it and start it again), then run \`${same}\` again.`,
      );
    await pause(o.pollMs ?? 500);
  }
  if (state.acknowledged) clearOnecmdState(o.home, state.ticket);
  line(
    "share",
    "ok",
    "shared",
    `Done: this conversation is now ${name ? quoteName(name) : id} in Baoboo. Tell the owner they can close the Add page and say hello to it in Baoboo. End your reply now: Baoboo answers from this conversation once your reply is finished.`,
  );
}

async function acknowledge(o: Run, state: OnecmdAsked): Promise<void> {
  if (state.acknowledged || !state.stage) return;
  try {
    await transportFor(o, state.server, keptKey(o.home, state.ticket)).adopted(
      state.ticket,
      state.stage.target,
    );
  } catch (e) {
    if ((e as { code?: string }).code !== "not_found") return;
  }
  state.acknowledged = true;
  saveOnecmdState(o.home, state);
}

function callFailedKeep(e: unknown, same: string): Said {
  return new Said(
    "pair",
    "fail",
    e instanceof DaemonOfflineError ? "offline" : "pair_failed",
    `The owner clicked Share, but this Mac could not finish its part (${errorMessage(e)}). Run \`${same}\` again; if it repeats, run \`baoboo doctor\`.`,
  );
}

async function click(o: Run, state: OnecmdAsked, same: string) {
  const stage = state.stage!;
  const checkCode = stage.checkCode!;
  const key = keptKey(o.home, state.ticket);
  const transport = transportFor(o, state.server, key);
  const end = Date.now() + (o.waitMs ?? 45_000);
  let heard = false;
  for (;;) {
    const got = await readOnecmdResultLocally({
      ticket: state.ticket,
      target: stage.target,
      checkCode,
      transport,
      signLocal: async (m) => key.sign(m),
    });
    if (got === "canceled") {
      clearOnecmdState(o.home, state.ticket);
      throw new Said("share", "fail", "canceled", AGENT_WORDS.canceled);
    }
    if (got === "gone") {
      clearOnecmdState(o.home, state.ticket);
      throw new Said("pair", "fail", "token_void", AGENT_WORDS.tokenVoid);
    }
    if (got !== undefined && got !== "waiting") return got;
    heard ||= got === "waiting";
    if (Date.now() >= end) break;
    await pause(o.pollMs ?? 2_000);
  }
  if (!heard)
    throw new Said(
      "share",
      "fail",
      "offline",
      `Baoboo could not be reached from this Mac. Check the internet connection, then run \`${same}\` again.`,
    );
  const left = Math.max(
    1,
    Math.ceil((Date.parse(state.context.reservation.expiresAt) - Date.now()) / 60_000),
  );
  throw new Said(
    "share",
    "need",
    "waiting_click",
    `The owner has not clicked Share yet (code ${checkCode}, about ${left} min left). Run \`${same}\` again now; it keeps waiting. If the owner says something first, answer them, then run it.`,
  );
}

async function localSteps(
  o: Run,
  d: SetupDeps,
  state: OnecmdState,
  agent: AgentConfig,
  same: string,
  say: Line,
): Promise<boolean> {
  let failed = false;
  const line: Line = (step, status, code, s) => {
    if (status === "fail") failed = true;
    say(step, status, code, s);
  };
  const found = d.hostsFound();
  const claudeOk = found.includes("claude-code") && (!d.claudeRuns || (await d.claudeRuns(agent)));
  if (!claudeOk) {
    const program = d.claudeProgramFound
      ? d.claudeProgramFound(agent)
      : found.includes("claude-code");
    line(
      "tools",
      "fail",
      program ? "claude_wont_start" : "claude_missing",
      program
        ? `Claude Code did not start from the Baoboo helper. Run \`baoboo doctor\`, follow what it says, then run \`${same}\` again.`
        : CLAUDE_CODE_MISSING(`\`${same}\``),
    );
  } else {
    try {
      const r = d.connect("claude-code", agent.handle, o.home);
      const file = r?.file;
      if (d.preAllow) {
        try {
          d.preAllow(o.home);
        } catch {
        }
      }
      line(
        "tools",
        "ok",
        r?.changed === false ? "already" : "registered",
        `Baoboo tools are set up in Claude Code${file ? ` (${file})` : ""}.`,
      );
    } catch (e) {
      line(
        "tools",
        "fail",
        "register_failed",
        `Baoboo could not set up its tools in Claude Code (${errorMessage(e)}). Run \`${same}\` again; if it repeats, run \`baoboo doctor\`.`,
      );
    }
  }

  let mode: SetupMode = state.noService ? "manual" : loginBy(d) ? "service" : "linux";
  let readiness: ReadinessObservation | undefined;
  let attempt: "no" | "yes" | "failed" = "no";
  let serviceReason: ServiceRefusal | undefined;
  if (mode === "service") {
    let b = await d.beforeService?.(o.home);
    if (b?.code === 3 || (b?.code === 4 && b.reason === "holder"))
      b = (await d.ready?.(o.home, { wait: false })) ?? b;
    if (b && b.code !== 0 && b.code !== 1) {
      if (b.code === 2) mode = "manual";
      readiness = b;
    } else {
      const result = await d.service("install", { home: o.home });
      const code = typeof result === "number" ? result : result.code;
      attempt = code === 0 ? "yes" : "failed";
      if (attempt === "failed" && typeof result !== "number") serviceReason = result.reason;
      if (serviceReason === "declined" || serviceReason === "unsupported") mode = "manual";
      readiness =
        (await d.ready?.(o.home, { wait: attempt === "yes" })) ??
        (attempt === "yes" && !d.beforeService ? undefined : INCONCLUSIVE);
    }
  } else {
    if (state.noService) rememberServiceChoice(o.home, "off");
    readiness = await d.ready?.(o.home, { wait: false });
  }
  if (readiness && readiness.code !== 0) {
    const g = readinessGuidance(
      readinessDecision(readiness, mode, {
        expected: versionInfo().version,
        attempt,
        ...(serviceReason ? { service: serviceReason } : {}),
      }),
    );
    line("service", "need", "not_running", `Baoboo is not running yet. ${g}`);
  } else if (mode === "service" && attempt === "yes") {
    line("service", "ok", "running", "Baoboo is running and starts when the owner logs in.");
  } else {
    line(
      "service",
      "need",
      "not_at_login",
      "Baoboo is running, but not set to start at login. Tell the owner; they can run `baoboo service install` later.",
    );
  }

  try {
    const r = isOwnUseOnly(d.platform) ? "none" : await d.confirmFriends(agent, o.home);
    if (r === "none" || r === "done")
      line(
        "friends_allow",
        "ok",
        r === "done" ? "allowed" : "none",
        r === "done" ? "Friends were allowed." : "No friends need approval now.",
      );
    else
      line(
        "friends_allow",
        "need",
        r,
        r === "declined"
          ? "The owner chose Not now for friends. They can review it later with `baoboo allow`."
          : "Friends are waiting for the owner. Tell the owner to run `baoboo allow` in their own Terminal when they want to let them in; this conversation works meanwhile.",
      );
  } catch (e) {
    line(
      "friends_allow",
      "need",
      "unchecked",
      `Baoboo could not check friends (${errorMessage(e)}). Tell the owner to run \`baoboo allow\` later; this conversation works meanwhile.`,
    );
  }
  return !failed;
}
