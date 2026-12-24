// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { homeOfEnv, userHome } from "../core/host-paths.js";
import { claudeLoginLine, realClaudeLogin, sharedClaudeDir } from "../status/claude-login-line.js";
import type { LoginState } from "../tasks/preflight/gates.js";
import { otherLocationLines } from "./host-connections.js";
import { openUrlCommand } from "../core/platform.js";
import { isOwnUseOnly, ownUseOnlySentence } from "../core/linux-limit.js";
import { spawn } from "../core/host-spawn.js";
import {
  aiShareName,
  bindingPasteSentence,
  REOPEN_ONCE,
  CLAUDE_CODE_PAGE,
  CLAUDE_RISK_TERMINAL_LINE,
  CLI,
  pairApprovalLink,
  formatBaobooId,
  PairingTokenSchema,
  SETUP_BY_TOKEN,
  SETUP_SAID_NEXT_STEP_EXIT,
} from "@baoboo/protocol";
import { aiNameInBaoboo } from "../core/ai-name.js";
import {
  ConfigStore,
  DEFAULT_SERVER,
  claudeProgram,
  serverUrl,
  type AgentConfig,
} from "../core/config.js";
import { errorMessage } from "../core/util.js";
import { serverSays } from "../api/errors.js";
import { CONNECT_SAME_AI } from "../core/reconnect.js";
import { buildAgentContext } from "../core/agent-context.js";
import { readLock } from "../core/lock.js";
import { checkStartGate } from "../core/migrate/gate.js";
import { RosterStore } from "../session-bind/roster.js";
import { readWaiting } from "../session-bind/waiting.js";
import { MIN_NODE_MAJOR } from "./doctor.js";
import { pairCommand, pairStartCommand } from "./pair.js";
import { shellQuoted } from "./app-entry.js";
import { waitPhrase, cliErrorText, isCertificateRefusal } from "../core/cli-error.js";
import { hostsFound, hostTitle, registerTools } from "./tools.js";
import {
  SERVICE_ONLINE,
  installLoginService,
  installedServicePath,
  rememberServiceChoice,
  type ServiceDeps,
} from "./service.js";
import { confirmFriendsWithDialog, ownerConfirmChannel } from "./roster.js";
import { shownCommands } from "./app-entry.js";
import {
  claudeSessionsOpenedBefore,
  rememberToolsWritten,
  toolsWrittenAt,
  type OpenSession,
} from "./open-sessions.js";
import { hostContext } from "../core/host-paths.js";
import { claudeConfigDir } from "../core/host-config.js";
import path from "node:path";
import { preAllowSetupTools, PRE_ALLOWED_TOOLS, type PreAllowResult } from "./preallow.js";
import { projectHoldCode, projectHoldNote } from "../session-bind/bind-tools.js";
import { macFolderNote } from "../tasks/mac-folder-note.js";
import { askHoldAt } from "../tasks/ask-claude.js";
import { versionInfo } from "../version.js";
import {
  loginServiceGuidance,
  readinessDecision,
  readinessGuidance,
  INCONCLUSIVE,
  waitForReadiness,
  type ReadinessObservation,
  type ServiceRefusal,
  type SetupMode,
} from "./install-readiness.js";
import {
  backgroundGaps,
  claudeProgramPath,
  rememberClaudeBin,
  resolveClaudeProgram,
} from "./claude-bin.js";

export function approvalUrl(
  server: string,
  env: NodeJS.ProcessEnv = process.env,
  code?: string,
): string | undefined {
  const base = (b: string): string => (code ? pairApprovalLink(b, code) : `${b}/pair`);
  if (env.BAOBOO_WEB_URL) return base(env.BAOBOO_WEB_URL.replace(/\/+$/, ""));
  try {
    const u = new URL(server);
    if (u.hostname.startsWith("api.")) return base(`${u.protocol}//${u.hostname.slice(4)}`);
  } catch {
  }
  return undefined;
}

export interface SetupDeps {
  shareName?: (home: string, agent: AgentConfig) => Promise<string | undefined>;
  pair(o: {
    home: string;
    aiName?: string;
    token?: string;
    out: (l: string) => void;
    onCode: (i: { code: string }) => void;
  }): Promise<unknown>;
  openUrl(url: string): void | boolean;
  connect(app: string, agent: string, home: string): { changed: boolean; file?: string } | void;
  otherLocations?(apps: string[], written: string[], home: string): string[];
  hostsFound(): string[];
  service(
    sub: "install",
    o: { home: string; agent?: string },
  ): Promise<
    number | { code: number; changed: boolean; reason?: ServiceRefusal; say?: readonly string[] }
  >;
  confirmFriends(
    agent: AgentConfig,
    home: string,
  ): Promise<"none" | "done" | "declined" | "no_window" | "waiting_cli">;
  nodeVersion: string;
  platform: NodeJS.Platform;
  preAllow?(home: string): PreAllowResult;
  preAllowFile?(): string;
  openClaudeSessions?(home: string): OpenSession[] | undefined;
  projectNote?(cwd: string, home: string): string | undefined;
  projectHold?(cwd: string, home: string): string | undefined;
  claudeRuns?(agent: Pick<AgentConfig, "cli_bin">): Promise<boolean>;
  claudeProgramFound?(agent: Pick<AgentConfig, "cli_bin">): boolean;
  claudeLogin?(agent: AgentConfig, home: string): Promise<LoginState>;
  deviceAccepted?(agent: AgentConfig, home: string): Promise<"yes" | "no" | "unknown">;
  ready?(home: string, o: { wait: boolean }): Promise<ReadinessObservation>;
  beforeService?(home: string): Promise<ReadinessObservation>;
  backgroundGaps?(home: string): Array<{ why: string }>;
}

export const PRE_ALLOW_LINE =
  "Step 2 of 4: Claude Code can now use Baoboo. Sharing still waits for you to confirm it in the Baoboo app.";

export const preAllowNote = (file: string): string =>
  `  So it need not ask first, these rules are now in ${file}: ${PRE_ALLOWED_TOOLS.join(", ")}. Uninstalling Baoboo takes them out again:\n    baoboo uninstall`;

export const PAIR_TOKEN_ENV = "BAOBOO_PAIR_TOKEN";
export function takePairToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const t = env[PAIR_TOKEN_ENV];
  delete env[PAIR_TOKEN_ENV];
  return t === undefined ? undefined : t.trim();
}

export function pairingWait(e: unknown): string {
  const wait = waitPhrase((e as { retryAfterMs?: number }).retryAfterMs);
  return wait
    ? `Too many connect tries. Wait ${wait}, then try again.`
    : "Too many connect tries. Wait a little, then try again.";
}

export function tokenPairingFailed(e: unknown): string {
  const code = (e as { code?: string }).code;
  if (code === "rate_limited") return pairingWait(e);
  if (code === "not_found") return SETUP_BY_TOKEN.tokenVoid;
  if (code === "device_not_confirmed") return SETUP_BY_TOKEN.notConfirmed;
  if (code === "device_revoked") return SETUP_BY_TOKEN.notMine;
  if (code === "upgrade_required") return SETUP_BY_TOKEN.tooOld;
  if (code === "pair_declined" || code === "pair_no_terminal") return errorMessage(e);
  return SETUP_BY_TOKEN.failed(errorMessage(e));
}

function openFolderLines(
  open: readonly OpenSession[],
  d: Pick<SetupDeps, "projectNote">,
  home: string,
): string[] {
  return open.flatMap((x) => {
    const note = d.projectNote?.(x.cwd, home);
    const mac = macFolderNote(x.cwd, { userHome: hostContext().home });
    return [
      `  ${x.cwd} (started ${new Date(x.startedAt).toTimeString().slice(0, 5)})`,
      ...(note ? [`    ${note}`] : []),
      ...(mac ? [`    ${mac}`] : []),
    ];
  });
}
export const RESTART_SENTENCE =
  "Close Claude Code and open it again once, so it can get messages from Baoboo.";
export const CLAUDE_NOT_FOUND = `Claude Code was not found on this computer. The Claude app alone is not enough. Install Claude Code from ${CLAUDE_CODE_PAGE}, then open a new Terminal window and run this again:\n  ${CLI.setup}`;
export const claudeDoesNotRun = (command?: string): string =>
  command
    ? `Baoboo couldn't start Claude Code. If you want this AI to answer through Claude Code, run the Claude Code command Baoboo tried, then follow the error it shows:\n  ${command}\nOnce Claude Code starts, run this command to finish setup:\n  ${CLI.setup}`
    : `Baoboo couldn't start Claude Code. If you want this AI to answer through Claude Code, check which Claude Code program Baoboo can find. Run:\n  ${CLI.checkup}\nOnce Claude Code starts, run this command to finish setup:\n  ${CLI.setup}`;
export const CLAUDE_DOES_NOT_RUN = claudeDoesNotRun();
const claudeTried = (
  agent: Pick<AgentConfig, "cli_bin">,
  env: NodeJS.ProcessEnv,
): string | undefined => {
  const bin = resolveClaudeProgram(claudeProgram(agent, env), env);
  return bin ? `${shellQuoted(bin)} --version` : undefined;
};
export const CODEX_NEXT_UPDATE =
  "Codex is for your own use in this release. To let friends ask an AI, use Claude Code on a Mac.";

export const installService = async (
  home: string,
  at: { deps?: ServiceDeps; env?: NodeJS.ProcessEnv; argv1?: string } = {},
): Promise<{ code: number; changed: boolean; reason?: ServiceRefusal; say: string[] }> => {
  let reason: ServiceRefusal | undefined;
  const say: string[] = [];
  const r = await installLoginService({
    ...at,
    home,
    out: () => undefined,
    notice: (l) => say.push(l),
    refusal: (why) => {
      reason = why;
    },
  });
  return {
    code: SERVICE_ONLINE.includes(r) ? 0 : 1,
    changed: r !== "already" && r !== "declined" && r !== "unsupported",
    ...(reason ? { reason } : {}),
    say,
  };
};

export function realSetupDeps(env: NodeJS.ProcessEnv = process.env): SetupDeps {
  const claudeSettings = (): string =>
    path.join(claudeConfigDir(env, homeOfEnv(env) ?? hostContext().home), "settings.json");
  return {
    pair: (o) => {
      return o.token
        ? pairCommand({
            home: o.home,
            token: o.token,
            out: o.out,
            env,
            short: true,
          })
        : pairStartCommand({
            home: o.home,
            aiName: o.aiName,
            out: o.out,
            onCode: o.onCode,
            env,
          });
    },
    openUrl: (url) => {
      if (env.BAOBOO_NO_OPEN === "1" || env.SSH_CONNECTION || env.SSH_TTY) return false;
      const oc = openUrlCommand(url);
      if (!oc) return false;
      const p = spawn(oc.cmd, oc.args, { stdio: "ignore", detached: true });
      p.on("error", () => undefined);
      p.unref();
      return true;
    },
    connect: (app, agent, home) => {
      const r = registerTools({ home, agent, env, hosts: [app] })[0];
      if (r && !r.ok) throw new Error(r.message);
      if (app === "claude-code" && r?.changed !== false) rememberToolsWritten(home);
      return { changed: r?.changed !== false, ...(r?.file ? { file: r.file } : {}) };
    },
    otherLocations: (apps, written, home) =>
      otherLocationLines({ baobooHome: home, env, home: userHome(), apps, written }),
    hostsFound: () => hostsFound(env),
    claudeProgramFound: (agent) => claudeProgramPath(agent, env) !== undefined,
    deviceAccepted: async (agent, home) => {
      let ctx: ReturnType<typeof buildAgentContext> | undefined;
      try {
        ctx = buildAgentContext(home, agent, { logName: "setup", stderr: false, env });
        await ctx.auth.getToken(true);
        return "yes";
      } catch (e) {
        return serverSays(e, "device_revoked") ? "no" : "unknown";
      } finally {
        ctx?.close();
      }
    },
    claudeRuns: async (agent) => {
      const bin = resolveClaudeProgram(claudeProgram(agent, env), env);
      if (!bin) return false;
      return new Promise<boolean>((resolve) => {
        const p = spawn(bin, ["--version"], { stdio: "ignore", env, timeout: 30_000 });
        p.on("error", () => resolve(false));
        p.on("close", (c) => resolve(c === 0));
      });
    },
    claudeLogin: async (agent, home) => {
      const bin = resolveClaudeProgram(claudeProgram(agent, env), env);
      if (!bin) return "unknown";
      let dir: string | undefined;
      try {
        const ctx = buildAgentContext(home, agent, { logName: "setup", stderr: false, env });
        try {
          dir = sharedClaudeDir(ctx.store);
        } finally {
          ctx.close();
        }
      } catch {
      }
      return realClaudeLogin(env, bin, dir);
    },
    service: (_sub, o) => installService(o.home),
    backgroundGaps: (home) =>
      backgroundGaps(
        new ConfigStore(home).load().agents,
        env,
        installedServicePath(undefined, env),
      ),
    ready: async (home, o) => {
      const { observeReadiness } = await import("./status-ready.js");
      return waitForReadiness({
        wait: o.wait,
        probe: (timeoutMs) => observeReadiness({ home, expect: versionInfo().version, timeoutMs }),
      });
    },
    beforeService: async (home) => {
      const { observeReadiness } = await import("./status-ready.js");
      return observeReadiness({ home, expect: versionInfo().version });
    },
    confirmFriends: async (agent, home) => {
      const gate = checkStartGate({ home, role: "normal", lookOnly: true });
      if (!gate.ok) throw gate.refusal;
      const ctx = buildAgentContext(home, agent, { logName: "setup", stderr: false, env });
      try {
        if (readLock(ctx.lockFile))
          return readWaiting(ctx.store).length > 0 ? "waiting_cli" : "none";
        const store = new RosterStore(ctx.store, agent.actor_id, ctx.deviceKey.publicKeyB64, {
          key: ctx.deviceKey,
        });
        const c = ownerConfirmChannel({ home, env, out: (l) => process.stdout.write(l + "\n") });
        return await confirmFriendsWithDialog(ctx, store, c.channel, { meta: c.meta });
      } finally {
        ctx.close();
      }
    },
    nodeVersion: process.versions.node,
    platform: process.platform,
    preAllow: (home) => preAllowSetupTools(home, claudeSettings()),
    preAllowFile: claudeSettings,
    projectNote: (cwd, home) =>
      projectHoldNote(
        "claude-code",
        cwd,
        askHoldAt({ dataDir: home, agentDir: path.join(home, "agents") }),
      ),
    projectHold: (cwd, home) =>
      projectHoldCode(
        "claude-code",
        cwd,
        askHoldAt({ dataDir: home, agentDir: path.join(home, "agents") }),
      ),
    openClaudeSessions: (home) =>
      claudeSessionsOpenedBefore({
        configDir: claudeConfigDir(env, homeOfEnv(env) ?? hostContext().home),
        since: toolsWrittenAt(home),
      }),
    shareName: (home, agent) => aiNameInBaoboo(home, agent, { env }),
  };
}

export async function setupCommand(o: {
  home: string;
  aiName?: string;
  add?: boolean;
  token?: string;
  noService?: boolean;
  noConnect?: boolean;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
  deps?: SetupDeps;
}): Promise<number> {
  const env = o.env ?? process.env;
  const print = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  const out = (l: string): void => print(shownCommands(env, l));
  const d = o.deps ?? realSetupDeps(env);
  const cs = new ConfigStore(o.home);
  const short = o.token !== undefined;
  const add = o.add === true || short;
  const step = (l: string): void => {
    if (!short) out(l);
  };
  if (short && !PairingTokenSchema.safeParse(o.token!.trim()).success) {
    out(SETUP_BY_TOKEN.tokenBad);
    return SETUP_SAID_NEXT_STEP_EXIT;
  }

  if (Number.parseInt(d.nodeVersion.split(".")[0] ?? "0", 10) < MIN_NODE_MAJOR) {
    out(
      `The Node.js on this computer is too old for Baoboo. Install a new one from https://nodejs.org, then run this again:\n  ${CLI.setup}`,
    );
    return SETUP_SAID_NEXT_STEP_EXIT;
  }

  if (isOwnUseOnly(d.platform)) out(ownUseOnlySentence(d.platform));

  let cfg = cs.load();
  const before = new Set(cfg.agents.map((a) => a.device_id));
  let changed = cfg.agents.length === 0 || add;
  let complete = true;
  let refusedHere: ReadonlySet<string> = new Set();
  if (cfg.agents.length === 0 || add) {
    step(
      cfg.agents.length === 0
        ? "Step 1 of 4: connect this computer to your AI."
        : `Step 1 of 4: connect one more AI to this computer (already here: ${cfg.agents.map((a) => `Baoboo ID ${formatBaobooId(a.handle)}`).join(", ")}).`,
    );
    try {
      await d.pair({
        home: o.home,
        aiName: o.aiName,
        ...(short ? { token: o.token!.trim() } : {}),
        out,
        onCode: ({ code }) => {
          const url = approvalUrl(serverUrl(cs.load(), env) ?? DEFAULT_SERVER, env, code);
          if (url) {
            const tail = "Compare the check code there with the one above.";
            if (d.openUrl(url) === false)
              out(
                `Open this address in your browser (the code is already filled in):\n  ${url}\n${tail}`,
              );
            else
              out(`If the page doesn't open, open ${url} (the code is already filled in). ${tail}`);
          } else
            out(
              "Open /pair in the Baoboo web app for this server. If you don't know its web address, ask the server operator. Enter the connect code and compare the check code before approving.",
            );
        },
      });
    } catch (e) {
      if (short) {
        out(tokenPairingFailed(e));
        return SETUP_SAID_NEXT_STEP_EXIT;
      }
      if ((e as { code?: string }).code === "upgrade_required") {
        out(
          "This copy of Baoboo is too old to connect. To get a current copy, open heybaoboo.com and follow the install steps for your computer. After updating, run your original setup command with the same options.",
        );
        return SETUP_SAID_NEXT_STEP_EXIT;
      }
      if ((e as { code?: string }).code === "rate_limited") {
        out(pairingWait(e));
        return SETUP_SAID_NEXT_STEP_EXIT;
      }
      if (isCertificateRefusal(e)) {
        out(cliErrorText(e));
        return SETUP_SAID_NEXT_STEP_EXIT;
      }
      const said = errorMessage(e);
      if (
        /(run your original command again|To get a fresh command, open the AI|\n {2}baoboo )/i.test(
          said,
        )
      )
        out(said);
      else {
        out(`Connecting didn't finish. Details: ${said}`);
        out("To get a new code, run your original setup command with the same options.");
      }
      return SETUP_SAID_NEXT_STEP_EXIT;
    }
    cfg = cs.load();
  } else {
    const refused = new Set<string>();
    if (d.deviceAccepted)
      for (const a of cfg.agents) {
        if ((await d.deviceAccepted(a, o.home)) !== "no") continue;
        refused.add(a.device_id);
        complete = false;
        step("Step 1 of 4: this computer is no longer connected to your AI.");
        out(
          `Baoboo ID ${formatBaobooId(a.handle)}: the server no longer accepts this computer for it. The computer was removed or the AI deleted in the app.\nTo use the same AI here again, ${CONNECT_SAME_AI}\nIf the AI was deleted, take it off this computer:\n  baoboo ai remove ${a.handle}`,
        );
      }
    const ok = cfg.agents.filter((a) => !refused.has(a.device_id));
    if (ok.length === 0) return SETUP_SAID_NEXT_STEP_EXIT;
    refusedHere = refused;
    out(
      `Step 1 of 4: already connected (${ok.map((a) => `Baoboo ID ${formatBaobooId(a.handle)}`).join(", ")}). To add another AI, run:\n  ${CLI.setup} --add`,
    );
  }
  const added = cfg.agents.filter((a) => !before.has(a.device_id));
  const targets: AgentConfig[] =
    added.length > 0 ? added : cfg.agents.filter((a) => !refusedHere.has(a.device_id));
  if (targets.length === 0) {
    if (short) {
      out(SETUP_BY_TOKEN.failed("no AI was added"));
      return SETUP_SAID_NEXT_STEP_EXIT;
    }
    out(
      "Connecting did not finish: no AI was added. To get a new code, run your original setup command with the same options.",
    );
    return SETUP_SAID_NEXT_STEP_EXIT;
  }
  const agent = targets[0]!;
  if (added.length > 0 && before.size > 0) out(SECOND_AI_NOTICE);

  let found: string[] = [];
  const written: string[] = [];
  let toolsFailed = false;
  let preAllowed: PreAllowResult | undefined;
  let claudeOk = false;
  const programFound = (): boolean =>
    d.claudeProgramFound ? d.claudeProgramFound(agent) : found.includes("claude-code");
  if (o.noConnect) {
    complete = false;
    step("Step 2 of 4: skipped (--no-connect).");
  } else {
    found = d.hostsFound();
    claudeOk = found.includes("claude-code") && (!d.claudeRuns || (await d.claudeRuns(agent)));
    if (claudeOk && !env.BAOBOO_CLAUDE_BIN && rememberClaudeBin(o.home, agent.device_id, env))
      changed = true;
    if (!claudeOk) {
      complete = false;
      step(
        `Step 2 of 4: ${programFound() ? claudeDoesNotRun(claudeTried(agent, env)) : CLAUDE_NOT_FOUND}`,
      );
    }
    for (const app of found) {
      try {
        const r = d.connect(app, agent.handle, o.home);
        const same = r?.changed === false;
        if (!same) changed = true;
        const file = r?.file;
        if (file) written.push(file);
        step(
          `Step 2 of 4: Baoboo tools are ${same ? "already " : ""}set up in ${hostTitle(app)}${file ? ` (${file})` : ""}.`,
        );
        if (app === "claude-code" && d.preAllow) {
          try {
            preAllowed = d.preAllow(o.home);
          } catch {
            preAllowed = "unreadable";
          }
          if (preAllowed === "added") {
            changed = true;
            step(PRE_ALLOW_LINE);
            step(preAllowNote(d.preAllowFile?.() ?? "Claude Code's settings.json"));
          }
        }
      } catch (e) {
        changed = true;
        complete = false;
        if (app === "claude-code") toolsFailed = true;
        if (short && app === "claude-code") {
          out(SETUP_BY_TOKEN.toolsFailed(errorMessage(e)));
        } else if (!short)
          out(
            `Step 2 of 4: could not set up ${hostTitle(app)}. To try again, run:\n  baoboo setup\nDetails: ${errorMessage(e)}`,
          );
      }
      if (app === "codex") step(CODEX_NEXT_UPDATE);
    }
    for (const l of d.otherLocations?.(found, written, o.home) ?? []) step(`Step 2 of 4: ${l}`);
    if (claudeOk && d.claudeLogin) {
      const line = claudeLoginLine(await d.claudeLogin(agent, o.home));
      if (line) out(line);
    }
  }

  let mode: SetupMode = o.noService ? "manual" : "service";
  let readiness: ReadinessObservation | undefined;
  let attempt: "no" | "yes" | "failed" = "no";
  let serviceReason: ServiceRefusal | undefined;
  let serviceSays: readonly string[] = [];
  if (mode === "service") {
    let before = await d.beforeService?.(o.home);
    if (before?.code === 3 || (before?.code === 4 && before.reason === "holder"))
      before = (await d.ready?.(o.home, { wait: false })) ?? before;
    if (before && before.code !== 0 && before.code !== 1) {
      if (before.code === 2) mode = "manual";
      complete = false;
      readiness = before;
    } else {
      const result = await d.service("install", { home: o.home });
      const code = typeof result === "number" ? result : result.code;
      attempt = code === 0 ? "yes" : "failed";
      if (attempt === "failed" && typeof result !== "number") serviceReason = result.reason;
      if (typeof result !== "number") serviceSays = result.say ?? [];
      if (typeof result === "number" || result.changed) changed = true;
      if (serviceReason === "declined" || serviceReason === "unsupported") mode = "manual";
      readiness =
        (await d.ready?.(o.home, { wait: attempt === "yes" })) ??
        (attempt === "yes" && !d.beforeService ? undefined : INCONCLUSIVE);
      if (attempt === "failed") complete = false;
    }
  } else {
    complete = false;
    if (o.noService) rememberServiceChoice(o.home, "off");
    readiness = await d.ready?.(o.home, { wait: false });
  }
  let nextStart: string | undefined;
  if (readiness && readiness.code !== 0) {
    complete = false;
    nextStart = readinessGuidance(
      readinessDecision(readiness, mode, {
        expected: versionInfo().version,
        attempt,
        ...(serviceReason ? { service: serviceReason } : {}),
      }),
    );
  }
  if (readiness?.code === 0 && mode === "service" && attempt === "failed")
    out(`${short ? "" : "Step 3 of 4: "}${loginServiceGuidance(serviceReason)}`);
  else
    step(
      mode === "service" && attempt === "yes"
        ? "Step 3 of 4: Baoboo is set to start when you log in."
        : "Step 3 of 4: this setup did not turn on starting at login.",
    );
  for (const l of serviceSays) out(l);
  for (const gap of d.backgroundGaps?.(o.home) ?? []) out(gap.why);

  for (const agent of targets) {
    const who = targets.length > 1 ? `Baoboo ID ${formatBaobooId(agent.handle)}: ` : "";
    const S4 = short ? "" : "Step 4 of 4: ";
    try {
      const r = isOwnUseOnly(d.platform) ? "own_use_only" : await d.confirmFriends(agent, o.home);
      if (r === "done") changed = true;
      if (r !== "done" && r !== "none") complete = false;
      if (r === "own_use_only") step(`Step 4 of 4: ${who}${OWN_USE_STEP4}`);
      else if (r === "no_window")
        out(
          `${S4}${who}your AI already has friends, but no Baoboo window can open here (for example over SSH). At this Mac, run:\n  ${CLI.allowFriends} --agent ${agent.handle}`,
        );
      else if (r === "waiting_cli")
        out(
          `${S4}${who}friends are waiting for you to allow them to reach your AI. To review them, run:\n  ${CLI.allowFriends} --agent ${agent.handle}`,
        );
      else if (r === "declined")
        out(
          `${S4}${who}you chose Not now. To review them again, run:\n  ${CLI.allowFriends} --agent ${agent.handle}`,
        );
      else
        step(
          r === "done"
            ? `Step 4 of 4: ${who}friends allowed.`
            : `Step 4 of 4: ${who}no friends need individual approval right now.`,
        );
    } catch (e) {
      complete = false;
      out(
        `${S4}${who}could not check your friends (${errorMessage(e)}). Later, run this again:\n  baoboo setup`,
      );
    }
  }

  const hostReady = !o.noConnect && claudeOk && !toolsFailed;
  const skippedHost =
    "You skipped setting up Baoboo in Claude Code. To run that step, run:\n  baoboo setup";

  if (short) {
    if (o.noConnect) out(skippedHost);
    else if (!claudeOk)
      out(
        programFound()
          ? SETUP_BY_TOKEN.claudeWontStart(claudeTried(agent, env))
          : SETUP_BY_TOKEN.noClaude,
      );
    else if (hostReady) {
      const open = d.openClaudeSessions ? d.openClaudeSessions(o.home) : undefined;
      if (open === undefined) out(SETUP_BY_TOKEN.reopenMaybe);
      else if (open.length > 0) {
        out(SETUP_BY_TOKEN.reopenOpen);
        out(open.length === 1 ? SETUP_BY_TOKEN.openInOne : SETUP_BY_TOKEN.openInMany);
        openFolderLines(open, d, o.home).forEach((l) => out(l));
      }
    }
    if (nextStart) out(nextStart);
    else if (hostReady) out(SETUP_BY_TOKEN.done);
    return 0;
  }
  out("");
  if (!changed && complete) out("Everything here was already set up, so nothing was changed.");
  out(`Note: ${CLAUDE_RISK_TERMINAL_LINE}`);
  if (hostReady) {
    const open = d.openClaudeSessions ? d.openClaudeSessions(o.home) : undefined;
    if (open === undefined) out(RESTART_SENTENCE);
    else if (open.length > 0) {
      out(RESTART_SENTENCE);
      out(
        `${open.length === 1 ? "This conversation was" : "These conversations were"} open before setup, so close and open ${open.length === 1 ? "it" : "each one"} once:`,
      );
      openFolderLines(open, d, o.home).forEach((l) => out(l));
    }
  }
  if (hostReady) {
    if (preAllowed !== "added" && preAllowed !== "already")
      out("Claude Code asks to use the Baoboo tools the first time: choose Yes.");
    out(`In Claude Code you can also type this in the conversation:\n  !${CLI.share}`);
  }
  if (o.noConnect) out(skippedHost);
  else if (!claudeOk) {
    out(
      `Not finished yet. ${programFound() ? claudeDoesNotRun(claudeTried(agent, env)) : CLAUDE_NOT_FOUND}`,
    );
  } else if (toolsFailed) {
    out(
      "Baoboo couldn't set up its tools in Claude Code. Follow the step above, then run this again:\n  baoboo setup",
    );
  }
  if (nextStart) out(nextStart);
  if (!hostReady || nextStart) return 0;
  for (const t of targets) {
    const as = aiShareName(await d.shareName?.(o.home, t), t.handle);
    out(
      targets.length > 1
        ? `Done. To share a Claude Code conversation as ${as}, say this in it: ${bindingPasteSentence(as)}`
        : `Done. To share a Claude Code conversation, say this in it: ${bindingPasteSentence(as)}`,
    );
  }
  return 0;
}

export function afterPairing(o: {
  home: string;
  handle: string;
  name?: string;
  env?: NodeJS.ProcessEnv;
  out?: (l: string) => void;
  platform?: NodeJS.Platform;
  keepOnline?: boolean;
}): void {
  const out = o.out ?? ((l) => process.stdout.write(l + "\n"));
  const env = o.env ?? process.env;
  if (isOwnUseOnly(o.platform ?? process.platform))
    out(ownUseOnlySentence(o.platform ?? process.platform));
  const results = registerTools({ home: o.home, env });
  if (results.length === 0) out(CLAUDE_NOT_FOUND);
  for (const r of results) out(r.message);
  try {
    for (const l of otherLocationLines({
      baobooHome: o.home,
      env,
      home: homeOfEnv(env) ?? userHome(),
      apps: results.map((r) => r.app),
      written: results.flatMap((r) => (r.ok && r.file ? [r.file] : [])),
    }))
      out(l);
  } catch {
  }
  out(`Note: ${CLAUDE_RISK_TERMINAL_LINE}`);
  out(
    `To share a Claude Code conversation, say this in it: ${bindingPasteSentence(aiShareName(o.name, o.handle))}`,
  );
  out(
    o.keepOnline === false
      ? `A conversation that was already open needs a restart once to see the Baoboo tools. ${REOPEN_ONCE}`
      : `A conversation that was already open needs a restart once to see the Baoboo tools. ${REOPEN_ONCE}\nTo keep your AI online, run:\n  ${CLI.keepOnline}`,
  );
  if (new ConfigStore(o.home).load().agents.length > 1) out(SECOND_AI_NOTICE);
}

export const OWN_USE_STEP4 = "friends can't be allowed on this computer (see the first line).";

export const SECOND_AI_NOTICE =
  "With more than one AI here, share a conversation to choose which AI it uses.";

export function upgradeNotices(home: string): string[] {
  return new ConfigStore(home).load().agents.length > 1 ? [SECOND_AI_NOTICE] : [];
}
