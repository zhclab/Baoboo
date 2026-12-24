// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { activityCommand } from "./commands/activity.js";
import { parseArgs } from "node:util";
import { APP_UPDATES_ITSELF } from "./core/update-words.js";
import { settleRunningGroups } from "./headless/proc.js";
import { initHostContext, userHome as hostUserHome } from "./core/host-paths.js";
import { retryOwing } from "./core/removal-owed.js";
import { assertTestStateFolder, TestStateFolderError } from "./core/test-state-guard.js";
import { explicitTestStateFolder } from "./session-bind/roster-anchor.js";
import { baobooHome } from "./core/paths.js";
import { askPairToken, pairCli, PAIR_TOKEN_MISSING } from "./commands/pair.js";
import { statusCommand } from "./commands/status.js";
import { runMain } from "./commands/run-modes.js";
import { mcpCommand } from "./commands/mcp.js";
import { claudeCommand } from "./commands/claude.js";
import { logoutCommand } from "./commands/logout.js";
import { adaptersCommand } from "./commands/adapters.js";
import { connectCommand, disconnectCommand } from "./commands/connect.js";
import { bindCommand, keepCommand } from "./commands/bind.js";
import { linkCommand } from "./commands/link.js";
import { refuseInsideAiSession, rosterCommand } from "./commands/roster.js";
import { accessCommand, hasGrantStore } from "./commands/access.js";
import { teamCommand } from "./commands/team.js";
import { TEAM_FOR_RELEASE, TEAM_NOT_AVAILABLE } from "./team/release-switch.js";
import { CODRIVE_MEASURED, SANDBOX_FOR_FRIENDS, levelOffered } from "./tasks/admission.js";
import { cliErrorText, canShowLocalAiSelectors } from "./core/cli-error.js";
import { findAgentHost } from "./core/agent-host.js";
import { ApiError } from "./api/errors.js";
import { officialServerOnly } from "./core/buildflags.js";
import { doctorCommand } from "./commands/doctor.js";
import { aiCommand } from "./commands/ai.js";
import { updateCheckCommand, updateCommand, updateNotice } from "./commands/update.js";
import { versionLine } from "./version.js";
import { versionReport } from "./version-report.js";
import { serviceCommand } from "./commands/service.js";
import {
  readinessReport,
  readinessVersion,
  serviceReportDetail,
  type RestartObservation,
  type ServiceRefusal,
} from "./commands/install-readiness.js";
import { setupCommand, takePairToken } from "./commands/setup.js";
import { agentSetupCommand } from "./commands/agent-mode.js";
import { stepLine } from "./commands/step-line.js";
import { shareThisConversation } from "./commands/share-agent.js";
import { uninstallCommand } from "./commands/uninstall.js";
import { setAutoUpdate } from "./core/auto-update.js";
import { appBundleOf, shellQuoted, shownCommands } from "./commands/app-entry.js";
import { isOwnUseOnly, LINUX_EXIT_CODE, ownUseOnlySentence } from "./core/linux-limit.js";
import type { DeviceDriver } from "@baoboo/protocol";
import { SETUP_BY_TOKEN, SETUP_SAID_NEXT_STEP_EXIT } from "@baoboo/protocol";
import {
  GATE_EXIT,
  GateRefusal,
  checkStartGate,
  cliGateRole,
  updatePassesGate,
} from "./core/migrate/gate.js";
import { DeviceKeyError, lostKeyStep } from "./core/keys.js";
import { LockUnsupportedError } from "./core/lock.js";
import { AmbiguousPublicAiError, ConfigError, ConfigStore } from "./core/config.js";
import { migrateCommand, migrationStatusLines } from "./commands/migrate.js";
import { serveRefusal } from "./mcp/refusal-server.js";
import { registerMigrationSteps } from "./core/migrate/steps/index.js";
import { restoreDataCommand } from "./commands/restore-data.js";
import { loadOwnSecrets } from "./core/own-secrets-load.js";

const TEAM_USAGE = `  baoboo team [allow [<Baoboo ID> ...] | remove <Baoboo ID>]
                                             your team: which of your AIs here may hand work to each other. allow
                                             (default: every AI here) asks once, in one Baoboo window; remove is at once
`;
const CODRIVE_IN_BUILD = CODRIVE_MEASURED.length > 0 && levelOffered("codrive");
export const HELP_LEVELS = [
  "ask",
  ...(SANDBOX_FOR_FRIENDS && levelOffered("sandbox") ? ["sandbox"] : []),
  ...(CODRIVE_IN_BUILD ? ["codrive"] : []),
].join("|");
const ME_USAGE = `  baoboo allow --me --level codrive          let yourself co-drive this AI (opens a Baoboo window)
`;
const USAGE = `baoboo - connect your AI to Baoboo

Start here (after installing):
  baoboo setup [--ai-name NAME] [--no-service] [--no-connect]
        Connect this computer. Baoboo also tries to add its tools to Claude Code and start when you log in on a Mac. Use the options above to skip either step.
        Run setup again to update this computer's setup. To check the connection, run:\n  baoboo status
  baoboo setup --add [--ai-name NAME]
        connects one more AI to this computer (you approve it in the Baoboo app)
  baoboo setup --token-from-env
        what the install command from the Baoboo page runs (the setup code in BAOBOO_PAIR_TOKEN): adds the AI the page made

Sharing a conversation:
  baoboo share [--ai <Baoboo ID>]            share the conversation you run this in as that AI (you confirm in the Baoboo app)
  baoboo share --this-conversation --ai <Baoboo ID>   ask to share this conversation with that AI
  baoboo stop-sharing [--local] [--ai <Baoboo ID>]   stop sharing it (--local: stop right now on this computer)
  baoboo sharing [--ai <Baoboo ID>] [--json]   show whether a conversation is shared (--json: for scripts)
  baoboo link [--ai <Baoboo ID>]             where to make the link that lets friends ask your AI (its page in the Baoboo app)
  baoboo allow [<Baoboo ID>]                 let your friends reach the shared conversation, or one friend by ID. You answer yourself:
                                             a click on the Baoboo window (macOS). Not available on Linux (see below) or Windows
  baoboo allow [<Baoboo ID>] --level ${HELP_LEVELS} [--budget low|standard|high] [--chat <id>] [--until YYYY-MM-DD]
                                             sharing levels: who can use this AI and how. Each step opens a Baoboo window
                                             on this computer and changes nothing until you click there
                                             (--budget: how much work a friend may ask for; --chat: only in that one chat; --until: when it ends)
  baoboo allow --repair-key                  trust this computer's approval key again (opens a Baoboo window)
${CODRIVE_IN_BUILD ? ME_USAGE : ""}  baoboo access [--history] | lower <Baoboo ID> [--level|--budget|--until] | remove <Baoboo ID> | stop
                | stop-group <group id> | stop-friends | only-confirmed on|off
                                             see who can use this AI, or take access away (at once, no window).
                                             only-confirmed on limits who can ask here; off can let more people ask
${TEAM_FOR_RELEASE ? TEAM_USAGE : ""}  On Linux, your AI is for your own use for now. To let friends ask it, connect it on a Mac. So on Linux, the allow command
  prints that sentence, changes nothing and exits with code 3 (0 = done, 1 = refused or failed, 3 = not available on this system).

Your AIs on this computer:
  baoboo ai list [--json]                    every AI here: its program, whether it runs, its folder
  baoboo ai add [--name NAME]                connect one more AI (you approve it in the Baoboo app)
  baoboo ai remove <Baoboo ID>               remove an AI from this computer

Other:
  baoboo pair [--name <name>] [--no-service]  connect with the setup code from the Baoboo page (it asks for it); also sets up Claude Code
                                             and tries to set up launch at login on macOS or Linux (--no-service skips setup)
  baoboo pair --start [--name <name>] [--ai-name <name>] [--no-service]   connect with a code (what baoboo setup does for you)
                                             (--name: this computer's name, --ai-name: the AI's name)
  baoboo status                              how Baoboo and your AIs are doing on this computer
  baoboo activity [--limit N]                what friends asked your AIs lately, and which files it changed here
  baoboo status --clear-queue                end the messages waiting in line (the one being answered carries on)
  baoboo run                                 start Baoboo in this terminal (run baoboo status to see which AIs are online)
  baoboo run --ai <Baoboo ID>                keep one AI online in this terminal only
  baoboo run --stop                          ask Baoboo's background program to stop after active answers have time to finish
  baoboo service install|uninstall|status    manage starting at login (on Linux, run baoboo service install to turn it on)
  baoboo doctor [--ai <Baoboo ID>]           check this computer (or one AI) and say what to fix
  baoboo doctor --clean-backups              remove old Baoboo backups of app settings (keeps the oldest and the newest 3)
  baoboo update [--check] [--force] | --auto on|off   Update the standalone CLI.
    Use --check to see the offer, or --force to reinstall or go back if the server allows it.
    For the Mac app, choose Check for Updates in the Baoboo menu.
  baoboo uninstall [--delete-keys]           stop it, undo what setup added, say what stays (--delete-keys asks before deleting local keys and data; --yes skips the question)
  baoboo logout [--ai <Baoboo ID>] [--all]   take an AI off this computer (--all: every AI here)
  baoboo mcp [--ai <Baoboo ID>]              what your AI apps start to reach Baoboo (you do not run this)
  baoboo claude [--ai <Baoboo ID>] [claude args...]   start Claude Code connected to Baoboo
  baoboo connect <app> | --list, baoboo disconnect <app>, baoboo adapters ...   other AI apps
  baoboo migrate [--check | --show-backup | --done]   finish Baoboo's update of its data on this computer, check it, list
                                             its backups, or mark what it changed as read
  baoboo restore-data <release>              return this computer's data to what an earlier release reads, before you install it
  baoboo migrate --assign <folder> <Baoboo ID>   give an old folder the update set aside to one of your AIs
  baoboo --version

`;

export const environmentLine = (officialOnly: boolean = officialServerOnly()): string =>
  `Environment: BAOBOO_HOME (default ~/.baoboo), ${officialOnly ? "" : "BAOBOO_SERVER, "}BAOBOO_CLAUDE_BIN\n` +
  "  (for the curious: BAOBOO_HOME keeps Baoboo's files somewhere other than ~/.baoboo; BAOBOO_CLAUDE_BIN says which Claude Code to use)\n";
export const usage = (): string => USAGE + environmentLine();

function agentChoice(home: string, chosen: string | undefined): { flag: string; needs: boolean } {
  if (chosen) return { flag: ` --agent ${shellQuoted(chosen)}`, needs: false };
  try {
    return new ConfigStore(home).load().agents.length > 1
      ? { flag: " --agent 'AI_ID'", needs: true }
      : { flag: "", needs: false };
  } catch {
    return { flag: "", needs: false };
  }
}

function allowHowTo(home: string, chosen: string | undefined): string {
  const { flag, needs } = agentChoice(home, chosen);
  return needs
    ? `To see your AIs and their Baoboo IDs, run:\n  baoboo ai list\nTo review your friends, replace AI_ID with that AI's Baoboo ID, then run:\n  baoboo allow${flag}\nFor one friend, replace FRIEND_ID and AI_ID with the Baoboo IDs, then run:\n  baoboo allow 'FRIEND_ID'${flag}\n`
    : `To review your friends, run:\n  baoboo allow${flag}\nFor one friend, replace FRIEND_ID with their Baoboo ID, then run:\n  baoboo allow 'FRIEND_ID'${flag}\n`;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const pairToken = takePairToken(process.env);
  initHostContext();
  const home = baobooHome();
  if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    if (rest.includes("--json")) {
      process.stdout.write(JSON.stringify(versionReport()) + "\n");
      return 0;
    }
    process.stdout.write(versionLine() + "\n");
    return 0;
  }
  try {
    assertTestStateFolder(process.env, explicitTestStateFolder());
  } catch (e) {
    if (!(e instanceof TestStateFolderError)) throw e;
    process.stderr.write(`baoboo: ${e.message}\n`);
    return 2;
  }
  if (cmd === "team" && !TEAM_FOR_RELEASE) {
    process.stderr.write(`${TEAM_NOT_AVAILABLE}\n`);
    return 1;
  }
  const installerSetup = cmd === "setup" && process.env.BAOBOO_INSTALLER_SETUP === "1";
  if (installerSetup) delete process.env.BAOBOO_INSTALLER_SETUP;
  const reportService =
    cmd === "service" &&
    (rest[0] === "install" || rest[0] === "restart") &&
    rest.includes("--report");
  if (
    cmd === "status" &&
    rest.length === 2 &&
    rest[0] === "--local-pairing" &&
    rest[1] === "--report"
  ) {
    const { localPairingReport } = await import("./commands/status-ready.js");
    process.stdout.write(localPairingReport(home) + "\n");
    return 0;
  }
  if (cmd === "status" && rest.includes("--ready")) {
    const i = rest.indexOf("--expect");
    const expect = i >= 0 ? rest[i + 1] : undefined;
    if (i >= 0 && (!expect || !readinessVersion(expect))) {
      process.stderr.write("Give the installed version after --expect.\n");
      return 8;
    }
    const { readyCommand } = await import("./commands/status-ready.js");
    const dog = setTimeout(() => process.exit(8), 5000);
    try {
      const report = rest.includes("--report");
      return await readyCommand({
        home,
        ...(expect ? { expect } : {}),
        report,
        ...(!report
          ? {
              error: (line: string) =>
                process.stderr.write(shownCommands(process.env, line) + "\n"),
            }
          : {}),
      });
    } finally {
      clearTimeout(dog);
    }
  }
  const gateRole = cliGateRole(cmd);
  if (gateRole) {
    const g = checkStartGate({ home, role: gateRole });
    if (!g.ok && !(cmd === "update" && updatePassesGate(g.refusal.reason))) {
      process.stderr.write(g.refusal.message + "\n");
      if (reportService) {
        process.stdout.write(
          readinessReport({ code: 7, reason: g.refusal.reason, refusal: g.refusal }, "service") +
            "\n",
        );
        return 7;
      }
      if (cmd === "mcp") {
        process.stdin.once("end", () => process.exit(GATE_EXIT));
        process.stdin.once("close", () => process.exit(GATE_EXIT));
        await serveRefusal(g.refusal.message);
        await new Promise<void>(() => undefined);
      }
      return GATE_EXIT;
    }
  }
  if (cmd !== "uninstall" && cmd !== "mcp")
    try {
      retryOwing(hostUserHome(), process.env, home, (l) => process.stderr.write(l + "\n"));
    } catch {
    }
  {
    const named = (flag: string): string[] =>
      rest.flatMap((a, i) =>
        a === flag
          ? [rest[i + 1] ?? ""]
          : a.startsWith(`${flag}=`)
            ? [a.slice(flag.length + 1)]
            : [],
      );
    const both = [...named("--ai"), ...named("--agent")];
    if (named("--ai").length > 0 && named("--agent").length > 0 && new Set(both).size > 1) {
      process.stderr.write(
        "--ai and --agent name the same AI, but you gave two different ones. Use only --ai.\n",
      );
      return 2;
    }
  }
  if (cmd === "run" || cmd === "migrate") registerMigrationSteps();
  loadOwnSecrets(home);
  if (!reportService && !installerSetup) updateNotice({ home, cmd });
  try {
    switch (cmd) {
      case "setup": {
        const { values } = parseArgs({
          args: rest,
          options: {
            "ai-name": { type: "string" },
            "no-service": { type: "boolean" },
            "no-connect": { type: "boolean" },
            add: { type: "boolean" },
            "token-from-env": { type: "boolean" },
            token: { type: "string" },
            agent: { type: "boolean" },
            "confirm-owner": { type: "string" },
          },
        });
        if (values.token !== undefined) {
          process.stdout.write(SETUP_BY_TOKEN.tokenBad + "\n");
          return installerSetup ? SETUP_SAID_NEXT_STEP_EXIT : 1;
        }
        if (values.agent || values["confirm-owner"] !== undefined)
          return await agentSetupCommand({
            home,
            ...(values["token-from-env"] ? { token: pairToken ?? "" } : {}),
            confirmOwner: values["confirm-owner"],
            noService: values["no-service"],
          });
        return await setupCommand({
          home,
          add: values.add,
          ...(values["token-from-env"] ? { token: pairToken ?? "" } : {}),
          aiName: values["ai-name"],
          noService: values["no-service"],
          noConnect: values["no-connect"],
        });
      }
      case "uninstall": {
        const { values } = parseArgs({
          args: rest,
          options: { "delete-keys": { type: "boolean" }, yes: { type: "boolean" } },
        });
        return await uninstallCommand({
          home,
          deleteKeys: !!values["delete-keys"],
          yes: !!values.yes,
          rawHome: process.env.BAOBOO_HOME,
        });
      }
      case "service": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            agent: { type: "string" },
            ai: { type: "string" },
            report: { type: "boolean" },
          },
        });
        if (values.report && !reportService) return 2;
        let reason: ServiceRefusal = "failed";
        let detail = "";
        const restarting = reportService && rest[0] === "restart";
        const restart: { proof?: RestartObservation } = {};
        const code = await serviceCommand({
          sub: positionals[0],
          home,
          agent: values.ai ?? values.agent,
          ...(restarting
            ? {
                out: () => undefined,
                restartObservation: (proof: RestartObservation) => {
                  restart.proof = proof;
                },
              }
            : reportService
              ? {
                  out: () => undefined,
                  sameHomeOnly: true,
                  refusal: (value: ServiceRefusal, information?: string) => {
                    reason = value;
                    if (value === "failed" && information)
                      detail = serviceReportDetail(information);
                  },
                }
              : {}),
        });
        if (restarting) {
          const proof = restart.proof;
          const refused = !proof || proof.kind === "refused";
          const reportCode = refused ? 1 : code;
          const reportReason = !proof
            ? "unknown"
            : proof.kind === "refused"
              ? proof.reason
              : proof.kind;
          process.stdout.write(`baoboo-service-v1 ${reportCode} ${reportReason} - -\n`);
          if (proof?.kind === "refused" && proof.detail)
            process.stderr.write(`Details: ${serviceReportDetail(proof.detail)}\n`);
          return reportCode;
        }
        if (reportService) {
          process.stdout.write(
            `baoboo-service-v1 ${code} ${code === 0 ? "installed" : reason} - -\n`,
          );
          if (detail) process.stderr.write(`Details: ${detail}\n`);
        }
        return code;
      }
      case "doctor": {
        const { values } = parseArgs({
          args: rest,
          options: { ai: { type: "string" }, "clean-backups": { type: "boolean" } },
        });
        return await doctorCommand({
          home,
          cleanBackups: values["clean-backups"] === true,
          ...(values.ai ? { ai: values.ai } : {}),
        });
      }
      case "ai":
        return await aiCommand({ home, argv: rest });
      case "restore-data":
        return await restoreDataCommand({ home, argv: rest });
      case "update": {
        const { values } = parseArgs({
          args: rest,
          options: {
            check: { type: "boolean" },
            auto: { type: "string" },
            force: { type: "boolean" },
          },
        });
        if (values.auto !== undefined) {
          if (values.auto !== "on" && values.auto !== "off")
            throw new Error("usage: baoboo update --auto on|off");
          if (appBundleOf()) {
            process.stdout.write(`${APP_UPDATES_ITSELF}\n`);
            return 0;
          }
          if (!setAutoUpdate(home, values.auto === "on")) {
            process.stdout.write(
              "Baoboo couldn't save that choice. Check that you can write to its folder, then try again.\n",
            );
            return 1;
          }
          process.stdout.write(
            values.auto === "on"
              ? "Saved. This standalone copy can check for updates while Baoboo runs in Terminal.\n"
              : "Automatic CLI updates are off. To update by hand, run:\n  baoboo update\n",
          );
          return 0;
        }
        return await updateCommand({ home, checkOnly: !!values.check, force: !!values.force });
      }
      case "update-check":
        await updateCheckCommand({ home });
        return 0;
      case "pair": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            name: { type: "string" },
            server: { type: "string" },
            driver: { type: "string" },
            start: { type: "boolean" },
            "ai-name": { type: "string" },
            "no-service": { type: "boolean" },
            "confirm-owner": { type: "string" },
          },
        });
        if (values["confirm-owner"] !== undefined)
          return await agentSetupCommand({
            home,
            confirmOwner: values["confirm-owner"],
            noService: values["no-service"],
          });
        const token = positionals[0] ?? (values.start ? undefined : await askPairToken());
        if (!values.start && !token) {
          process.stdout.write(PAIR_TOKEN_MISSING + "\n");
          return 1;
        }
        await pairCli({
          home,
          start: values.start,
          token,
          name: values.name,
          server: values.server,
          driver: values.driver as DeviceDriver | undefined,
          aiName: values["ai-name"],
          noService: values["no-service"],
        });
        return 0;
      }
      case "status": {
        await statusCommand({ home, clearQueue: rest.includes("--clear-queue") });
        for (const l of migrationStatusLines(home)) process.stdout.write(l + "\n");
        return 0;
      }
      case "activity": {
        const { values } = parseArgs({ args: rest, options: { limit: { type: "string" } } });
        const n = values.limit === undefined ? undefined : Number(values.limit);
        if (n !== undefined && !(Number.isInteger(n) && n >= 1)) {
          process.stdout.write("Usage: baoboo activity [--limit <number of runs, 1 or more>]\n");
          return 1;
        }
        await activityCommand({ home, ...(n !== undefined ? { limit: n } : {}) });
        return 0;
      }
      case "migrate": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: {
            check: { type: "boolean" },
            "show-backup": { type: "boolean" },
            done: { type: "boolean" },
            assign: { type: "boolean" },
            "stop-earlier": { type: "boolean" },
          },
          allowPositionals: true,
        });
        if (values.assign ? positionals.length !== 2 : positionals.length > 0) {
          process.stdout.write(
            "Usage: baoboo migrate [--check | --show-backup | --done | --assign <folder> <Baoboo ID>]\n",
          );
          return 1;
        }
        return await migrateCommand({
          home,
          check: !!values.check,
          showBackup: !!values["show-backup"],
          done: !!values.done,
          stopEarlier: !!values["stop-earlier"],
          ...(values.assign ? { assign: { folder: positionals[0]!, ai: positionals[1]! } } : {}),
        });
      }
      case "run": {
        const { values } = parseArgs({
          args: rest,
          options: { agent: { type: "string" }, ai: { type: "string" }, stop: { type: "boolean" } },
        });
        const code = await runMain({ home, agent: values.ai ?? values.agent, stop: !!values.stop });
        await settleRunningGroups();
        process.exit(code);
        return code;
      }
      case "mcp": {
        const { values } = parseArgs({
          args: rest,
          options: { agent: { type: "string" }, ai: { type: "string" } },
        });
        await mcpCommand({ home, ai: values.ai, agent: values.agent });
        await new Promise<void>(() => undefined);
        return 0;
      }
      case "claude": {
        let agent: string | undefined;
        let args = rest;
        if ((args[0] === "--ai" || args[0] === "--agent") && args[1]) {
          agent = args[1];
          args = args.slice(2);
        }
        return await claudeCommand({ home, agent, extraArgs: args });
      }
      case "logout": {
        const { values } = parseArgs({
          args: rest,
          options: { agent: { type: "string" }, ai: { type: "string" }, all: { type: "boolean" } },
        });
        await logoutCommand({ home, agent: values.ai ?? values.agent, all: values.all });
        return 0;
      }
      case "adapters": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { model: { type: "string" } },
        });
        return await adaptersCommand({
          home,
          sub: positionals[0],
          name: positionals[1],
          model: values.model,
        });
      }
      case "connect": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            list: { type: "boolean" },
            agent: { type: "string" },
            ai: { type: "string" },
            remote: { type: "boolean" },
            url: { type: "string" },
            token: { type: "string" },
            command: { type: "string" },
            print: { type: "boolean" },
            bind: { type: "boolean" },
            scheduled: { type: "string" },
            "config-dir": { type: "string" },
          },
        });
        connectCommand({
          configDir: values["config-dir"],
          home,
          app: positionals[0],
          list: values.list,
          agent: values.ai ?? values.agent,
          remote: values.remote,
          url: values.url,
          token: values.token,
          command: values.command,
          print: values.print,
          bind: values.bind,
          scheduled: values.scheduled ? Number(values.scheduled) : undefined,
        });
        return 0;
      }
      case "disconnect": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: { "config-dir": { type: "string" } },
        });
        disconnectCommand({ home, app: positionals[0], configDir: values["config-dir"] });
        return 0;
      }
      case "share":
      case "stop-sharing":
      case "sharing":
      case "bind":
      case "unbind":
      case "binding": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            agent: { type: "string" },
            ai: { type: "string" },
            keep: { type: "boolean" },
            local: { type: "boolean" },
            json: { type: "boolean" },
            "this-conversation": { type: "boolean" },
          },
        });
        if (values["this-conversation"]) {
          if (cmd !== "share" && cmd !== "bind")
            throw new Error("--this-conversation only works with the share command.");
          return await shareThisConversation({ home, agent: values.ai ?? values.agent });
        }
        if (values.keep) {
          if (cmd !== "share" && cmd !== "bind")
            throw new Error(
              "--keep only works when sharing a conversation, with the share command.",
            );
          return await keepCommand({
            home,
            ai: values.ai ?? values.agent ?? (positionals.join(" ") || undefined),
          });
        }
        if (positionals.length)
          throw new Error(
            `Baoboo did not expect "${positionals.join(" ")}" here. To see how to use it, run:\n  baoboo help`,
          );
        await bindCommand({
          home,
          agent: values.ai ?? values.agent,
          sub:
            cmd === "binding" || cmd === "sharing"
              ? "status"
              : cmd === "unbind" || cmd === "stop-sharing"
                ? "unbind"
                : "bind",
          local: !!values.local,
          json: !!values.json,
        });
        return 0;
      }
      case "link": {
        const { values } = parseArgs({
          args: rest,
          options: { agent: { type: "string" }, ai: { type: "string" } },
        });
        return await linkCommand({ home, agent: values.ai ?? values.agent });
      }
      case "allow": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            agent: { type: "string" },
            ai: { type: "string" },
            yes: { type: "boolean" },
            level: { type: "string" },
            budget: { type: "string" },
            chat: { type: "string" },
            until: { type: "string" },
            me: { type: "boolean" },
            "repair-key": { type: "boolean" },
          },
        });
        if (isOwnUseOnly()) {
          process.stdout.write(ownUseOnlySentence() + "\n");
          return LINUX_EXIT_CODE;
        }
        if (refuseInsideAiSession("allow", process.env, (l) => process.stdout.write(l + "\n")))
          return 1;
        const levels =
          values.level !== undefined ||
          values.budget !== undefined ||
          values.chat !== undefined ||
          values.until !== undefined ||
          !!values.me;
        if (values["repair-key"])
          return await accessCommand({
            home,
            agent: values.ai ?? values.agent,
            sub: "allow",
            repairKey: true,
          });
        if (levels || hasGrantStore(home, values.ai ?? values.agent))
          return await accessCommand({
            home,
            agent: values.ai ?? values.agent,
            sub: "allow",
            arg: positionals[0],
            level: values.level,
            budget: values.budget,
            chat: values.chat,
            until: values.until,
            me: values.me,
            yes: values.yes,
          });
        return await rosterCommand({
          home,
          agent: values.ai ?? values.agent,
          sub: positionals[0] ? "allow" : "review",
          arg: positionals[0],
          yes: values.yes,
        });
      }
      case "access": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            agent: { type: "string" },
            ai: { type: "string" },
            history: { type: "boolean" },
            level: { type: "string" },
            budget: { type: "string" },
            until: { type: "string" },
            chat: { type: "string" },
            yes: { type: "boolean" },
          },
        });
        if (positionals[0] === "allow") {
          if (isOwnUseOnly()) {
            process.stdout.write(ownUseOnlySentence() + "\n");
            return LINUX_EXIT_CODE;
          }
          process.stdout.write(allowHowTo(home, values.ai ?? values.agent));
          return 1;
        }
        return await accessCommand({
          home,
          agent: values.ai ?? values.agent,
          sub: positionals[0],
          arg: positionals[0] === "remove-device" ? positionals.slice(1).join("") : positionals[1],
          level: values.level,
          budget: values.budget,
          until: values.until,
          chat: values.chat,
          history: values.history,
          yes: values.yes,
        });
      }
      case "team": {
        const { positionals } = parseArgs({ args: rest, allowPositionals: true, options: {} });
        return await teamCommand({ home, sub: positionals[0], ids: positionals.slice(1) });
      }
      case "allowed":
      case "roster": {
        const { values, positionals } = parseArgs({
          args: rest,
          allowPositionals: true,
          options: {
            agent: { type: "string" },
            ai: { type: "string" },
            yes: { type: "boolean" },
            history: { type: "boolean" },
          },
        });
        if (["allow", "seed", "review"].includes(positionals[0] ?? "") && isOwnUseOnly()) {
          process.stdout.write(ownUseOnlySentence() + "\n");
          return LINUX_EXIT_CODE;
        }
        if (
          refuseInsideAiSession(positionals[0], process.env, (l) => process.stdout.write(l + "\n"))
        )
          return 1;
        return await rosterCommand({
          home,
          agent: values.ai ?? values.agent,
          sub: positionals[0],
          arg: positionals[1],
          yes: values.yes,
          history: values.history,
        });
      }
      case undefined:
      case "help":
      case "--help":
      case "-h":
        process.stdout.write(usage());
        return cmd === undefined ? 1 : 0;
      default:
        process.stderr.write(`Baoboo doesn't know "${cmd}". Here is what it can do:\n\n${usage()}`);
        return 1;
    }
  } catch (e) {
    const installerMigration = cmd === "migrate" && process.env.BAOBOO_INSTALLER_MIGRATION === "1";
    if (
      installerMigration &&
      !(
        e instanceof GateRefusal ||
        e instanceof LockUnsupportedError ||
        e instanceof DeviceKeyError
      )
    ) {
      process.stderr.write(
        "Baoboo could not finish checking its data update. To see what happened, run:\n  baoboo doctor\n",
      );
      return 10;
    }
    const keyStep =
      e instanceof DeviceKeyError
        ? e.reason === "insecure"
          ? e.fix
          : e.reason === "unreadable"
            ? e.fix
              ? `Make it readable for you only. Run this, then try again:\n  ${e.fix}`
              : "Make the key file readable for you only, then run this again."
            : e.handle
              ? lostKeyStep(e.handle)
              : undefined
        : undefined;
    if (cmd === "setup" && rest.includes("--agent"))
      process.stdout.write(
        stepLine(
          "pair",
          "fail",
          "unexpected",
          `Baoboo could not finish setup (${cliErrorText(e).split("\n")[0]}). Run the command below and tell the owner what it says`,
        ) + shownCommands(process.env, ":\n  baoboo doctor\n"),
      );
    if (installerSetup) {
      const update =
        (e instanceof ApiError && e.code === "upgrade_required") ||
        (e instanceof ConfigError && e.reason === "newer");
      const ownsRecovery =
        e instanceof ApiError ||
        e instanceof GateRefusal ||
        e instanceof LockUnsupportedError ||
        (e as { code?: unknown } | null)?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION";
      const detail = update
        ? APP_UPDATES_ITSELF
        : keyStep
          ? `Baoboo could not verify this computer's connection key. ${keyStep}`
          : ownsRecovery
            ? cliErrorText(e)
            : "Baoboo could not finish setup. To see what happened, run:\n  baoboo doctor";
      process.stderr.write(`${shownCommands(process.env, detail)}\n`);
    } else {
      const detail =
        e instanceof AmbiguousPublicAiError
          ? e.localCliMessage(
              canShowLocalAiSelectors({
                command: cmd,
                args: rest,
                terminal:
                  process.stdin.isTTY === true &&
                  process.stdout.isTTY === true &&
                  process.stderr.isTTY === true,
                ownerTerminal: () => process.platform !== "win32" && findAgentHost() === undefined,
              }),
            )
          : cliErrorText(e);
      process.stderr.write(`${detail}\n`);
      if (keyStep) process.stderr.write(`To fix it: ${keyStep}\n`);
    }
    if (e instanceof GateRefusal) return GATE_EXIT;
    if (installerSetup) return SETUP_SAID_NEXT_STEP_EXIT;
    if (installerMigration) return 10;
    return 1;
  }
}
