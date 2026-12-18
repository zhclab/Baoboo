// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { APPROVE_TOOL_NAME, mcpToolFullName } from "@baoboo/protocol";
import { buildArgv } from "./argv.js";
import { parseRun } from "./extract.js";
import { applySeed, attachMcp, detach } from "./mcp-attach.js";
import { adapterEnv } from "./policy.js";
import { expand, type Flags, type TemplateVars } from "./template.js";
import { AdapterWakeRunner, type TurnInput, type TurnResult } from "./wake-runner.js";
import type { ParsedRun } from "../headless/cli-types.js";
import { noBrowserDir } from "../headless/no-browser.js";
import { runStatus } from "../status/lifecycle.js";
import { specTerminal } from "../status/mappers/hosts.js";
import { feedAll } from "../status/mappers/types.js";

export class GenericCliExecutor extends AdapterWakeRunner {
  readonly tier = 2;

  protected async runTurn(t: TurnInput): Promise<TurnResult> {
    const { spec } = this.o;
    const agent = this.o.agent;
    let resumeId = t.resumeId;
    let attempt = 0;
    for (;;) {
      attempt++;
      const resumed = !!resumeId && !!spec.resume_args;
      const sessionId = resumed
        ? resumeId
        : spec.session.mode === "client_generated"
          ? randomUUID()
          : undefined;
      const prompt = await t.prompt(resumed);
      const files: string[] = [];
      const vars: TemplateVars = {
        workdir: t.workdir,
        session_dir: t.sessionDir,
        run_dir: t.runDir,
        managed_home: t.managedHome,
        mcp_url: t.mcpUrl,
        mcp_token: t.token,
        approve_tool: mcpToolFullName(APPROVE_TOOL_NAME),
        env: this.env,
        ...(agent.model ? { model: agent.model } : {}),
        ...(sessionId ? { session_id: sessionId } : {}),
      };
      if (spec.prompt.delivery === "arg") vars.prompt = prompt;
      if (spec.prompt.delivery === "file") {
        vars.prompt_file = path.join(t.sessionDir, `.baoboo-prompt-${t.wake.id}.md`);
        fs.writeFileSync(vars.prompt_file, prompt, { mode: 0o600 });
        files.push(vars.prompt_file);
      }
      applySeed(spec, vars, this.home);
      const attachment = attachMcp(spec, vars);
      try {
        if (attachment.configPath) vars.mcp_config = attachment.configPath;
        const flags: Flags = {
          first: !resumed,
          resume: resumed,
          confined: t.confine,
          policy: t.execPolicy,
          others: t.othersRun === true,
          model: !!agent.model,
          mcp_config: !!attachment.configPath,
          add_dirs: t.sessionDir !== t.workdir ? [t.sessionDir] : [],
        };
        const argv = buildArgv(spec, vars, flags, t.decision, agent.cli_args ?? []);
        const set: Record<string, string> = { ...attachment.env };
        for (const [k, v] of Object.entries({ ...spec.env.set, ...t.decision.policyEnv }))
          set[k] = expand(v, vars);
        Object.assign(set, t.runEnv ?? {});
        const env = adapterEnv(spec, this.env, t.confine, set);
        if (spec.sign_in) env.PATH = `${noBrowserDir(t.runDir)}:${env.PATH ?? "/usr/bin:/bin"}`;
        const signIn = spec.sign_in ? new RegExp(spec.sign_in.prompt_regex, "i") : undefined;
        let stoppedForSignIn = false;
        const wrapped = t.wrap(t.resolvedBin, argv);
        const handle = this.spawn({
          command: wrapped.command,
          args: wrapped.args,
          env,
          cwd: t.workdir,
          stdin: spec.prompt.delivery === "stdin" ? prompt : undefined,
          timeoutMs: t.timeoutMs,
          killGraceMs: spec.kill_grace_ms,
          onLine: (stream, line) => {
            if (stream === "stderr" && signIn?.test(line) && !stoppedForSignIn) {
              stoppedForSignIn = true;
              handle.cancel(0);
            }
            if (stream !== "stdout") return;
            const st = t.mapper.line(line);
            if (st) t.progress(st);
          },
          waitForTree: t.waitForTree,
          onLeaderExit: () =>
            t.progress(
              t.tracker.recordedOutcome(t.wake.id) === "replied"
                ? runStatus("working", "replied_finishing")
                : runStatus("working", "background"),
            ),
        });
        t.setCancel((forceMs) => handle.cancel(forceMs));
        const run = await handle.result;
        if (run.abandoned)
          this.log.warn(
            "its process group could not be confirmed stopped; the run was ended anyway",
            {
              wake_id: t.wake.id,
              pgid: handle.pid,
              members: run.abandonedMembers,
            },
          );
        const parsed: ParsedRun =
          spec.output.format === "none"
            ? { failed: false }
            : parseRun(spec.output, run, { file: (tpl) => expand(tpl, vars) });
        if (!t.mapper.sawOutput && run.stdout) feedAll(t.mapper, run.stdout);
        if (!t.mapper.terminal()) {
          try {
            const whole: unknown = JSON.parse(run.stdout.trim());
            if (whole && typeof whole === "object" && !Array.isArray(whole))
              t.mapper.line(JSON.stringify(whole));
          } catch {
          }
        }
        if ("setEnd" in t.mapper && typeof t.mapper.setEnd === "function")
          (t.mapper as { setEnd(s: unknown): void }).setEnd(specTerminal(spec.output, run, parsed));
        const bad = parsed.failed || run.exitCode !== 0;
        if (
          attempt === 1 &&
          resumeId &&
          !run.cancelled &&
          bad &&
          spec.missing_session_regex &&
          new RegExp(spec.missing_session_regex, "i").test(`${run.stdout}\n${run.stderr}`)
        ) {
          this.log.warn("session to resume is gone; starting a fresh one", { wake_id: t.wake.id });
          this.o.runtime.store.deleteSession(t.wake.conversation_id);
          resumeId = undefined;
          continue;
        }
        if (stoppedForSignIn) {
          run.cancelled = false;
          run.exitCode = 1;
          run.signal = null;
          parsed.failed = true;
        }
        const ok = run.exitCode === 0 && !parsed.failed && !run.timedOut;
        const sid = parsed.sessionId ?? (ok ? sessionId : undefined);
        return {
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          cancelled: run.cancelled,
          spawnError: run.spawnError,
          ...(run.signal ? { signal: run.signal } : {}),
          parsed,
          stderrTail: run.stderr,
          sessionId: sid,
          resumed,
          durationMs: run.durationMs,
          treeAlive: run.leftover === true,
          ...(run.abandoned
            ? { abandoned: true, abandonedMembers: run.abandonedMembers ?? [] }
            : {}),
          ...(stoppedForSignIn ? { stoppedFor: "signed_out" as const } : {}),
        };
      } finally {
        detach(attachment);
        for (const f of files) fs.rmSync(f, { force: true });
      }
    }
  }
}
