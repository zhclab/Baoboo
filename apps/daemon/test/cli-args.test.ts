// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildClaudeArgs,
  claudeChildEnv,
  isMissingSession,
  parseClaudeOutput,
  type ClaudeSpec,
} from "../src/headless/claude-cli.js";
import {
  MCP_TOKEN_ENV,
  buildCodexArgs,
  confinedEnv,
  parseCodexOutput,
  prepareCodexHome,
  syncCodexAuthBack,
  userCodexHome,
  type CodexSpec,
} from "../src/headless/codex-cli.js";
import { mapOutcome } from "../src/headless/result.js";

const claudeBase: ClaudeSpec = {
  extraArgs: [],
  sessionId: "11111111-1111-4111-8111-111111111111",
  resume: false,
  mcpConfigPath: "/RUN/mcp.json",
  execPolicy: "allow",
  builtinSandbox: true,
  confined: true,
  denyPaths: ["~/.ssh"],
  addDirs: [],
  workdir: "/WORK",
};

describe("claude argv", () => {
  it("first use: --session-id, strict MCP config, approve as the permission prompt tool, sandbox settings", () => {
    const a = buildClaudeArgs(claudeBase);
    expect(a.slice(0, 6)).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--session-id",
      claudeBase.sessionId,
    ]);
    expect(a).toContain("--strict-mcp-config");
    expect(a[a.indexOf("--mcp-config") + 1]).toBe("/RUN/mcp.json");
    expect(a[a.indexOf("--permission-prompt-tool") + 1]).toBe("mcp__baoboo__approve");
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    const settings = JSON.parse(a[a.indexOf("--settings") + 1]!);
    expect(settings.sandbox).toMatchObject({
      enabled: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
    });
    expect(settings.permissions.blockReadsOutsideWorkingDirectories).toBe(true);
    expect(a).not.toContain("--resume");
  });

  it("the prompt never goes into argv", () => {
    expect(buildClaudeArgs(claudeBase).join(" ")).not.toMatch(/baoboo_message/);
  });

  it("later use: --resume with the same id", () => {
    const a = buildClaudeArgs({ ...claudeBase, resume: true });
    expect(a.slice(4, 6)).toEqual(["--resume", claudeBase.sessionId]);
    expect(a).not.toContain("--session-id");
  });

  it("only the Baoboo MCP tools are pre-allowed, never file tools", () => {
    const a = buildClaudeArgs(claudeBase);
    expect(a.filter((x) => x.startsWith("--allowedTools"))).toEqual([
      "--allowedTools=mcp__baoboo__*",
    ]);
    expect(a.filter((x) => !x.startsWith("{")).join(" ")).not.toMatch(
      /\b(Write|Edit|MultiEdit)\b|Bash\(/,
    );
  });

  it("model, extra args and add-dir are passed through; readonly restricts the built-in tools", () => {
    const a = buildClaudeArgs({
      ...claudeBase,
      model: "haiku",
      extraArgs: ["--effort", "low"],
      addDirs: ["/S"],
      execPolicy: "readonly",
    });
    expect(a[a.indexOf("--model") + 1]).toBe("haiku");
    expect(a).toContain("--add-dir=/S");
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Grep,Glob");
    expect(a.slice(-2)).toEqual(["--effort", "low"]);
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("default");
  });

  it("the owner's own settings are ignored for a confined run and untouched otherwise", () => {
    expect(buildClaudeArgs(claudeBase)).toContain("--setting-sources");
    const open = buildClaudeArgs({ ...claudeBase, confined: false, builtinSandbox: false });
    for (const f of ["--setting-sources", "--settings", "--permission-mode"])
      expect(open).not.toContain(f);
  });

  it("without a sandbox the confined fallback asks for everything and still runs no hook", () => {
    const a = buildClaudeArgs({ ...claudeBase, builtinSandbox: false, execPolicy: "confirm" });
    expect(JSON.parse(a[a.indexOf("--settings") + 1]!)).toEqual({
      disableAllHooks: true,
      autoMemoryEnabled: false,
    });
    expect(a[a.indexOf("--permission-mode") + 1]).toBe("default");
  });

  it("drops the launching Claude Code's session variables from the child env", () => {
    const env = claudeChildEnv({
      PATH: "/bin",
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "x",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      ANTHROPIC_API_KEY: "k",
    });
    expect(env).toEqual({ PATH: "/bin", ANTHROPIC_API_KEY: "k" });
  });
});

describe("claude output", () => {
  const ok = JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "s-1",
    result: "SECRET MESSAGE TEXT",
    total_cost_usd: 0.0123,
    usage: {
      input_tokens: 4,
      output_tokens: 20,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 7,
    },
  });
  it("reads session id, usage and cost, and keeps no message text", () => {
    const p = parseClaudeOutput(ok);
    expect(p).toEqual({
      sessionId: "s-1",
      failed: false,
      error: undefined,
      usage: {
        input_tokens: 4,
        output_tokens: 20,
        cached_input_tokens: 100,
        cache_write_tokens: 7,
        cost_usd: 0.0123,
      },
    });
    expect(JSON.stringify(p)).not.toContain("SECRET");
  });
  it("flags errors even with exit code 0", () => {
    const p = parseClaudeOutput(
      JSON.stringify({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "No conversation found with session ID: x",
      }),
    );
    expect(p.failed).toBe(true);
    expect(p.error).toMatch(/No conversation found/);
    expect(isMissingSession("No conversation found with session ID: x", "")).toBe(true);
    expect(isMissingSession("", "something else")).toBe(false);
  });
  it("garbage or nothing is a failure, an event array is understood", () => {
    expect(parseClaudeOutput("").failed).toBe(true);
    expect(parseClaudeOutput("boom").failed).toBe(true);
    expect(parseClaudeOutput(`[{"type":"system"},${ok}]`).sessionId).toBe("s-1");
  });
});

const codexBase: CodexSpec = {
  extraArgs: [],
  cwd: "/WORK",
  mcpUrl: "http://127.0.0.1:1234/mcp",
  sandbox: "outer",
  execPolicy: "allow",
};

describe("codex argv", () => {
  it("first use: exec --json, no user config, outer sandbox means Codex's own is off, prompt from stdin", () => {
    const a = buildCodexArgs(codexBase);
    expect(a).toMatchInlineSnapshot(`
      [
        "exec",
        "-C",
        "/WORK",
        "--json",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "-c",
        "approval_policy="never"",
        "-c",
        "sandbox_mode="danger-full-access"",
        "-c",
        "mcp_servers.baoboo.url="http://127.0.0.1:1234/mcp"",
        "-c",
        "mcp_servers.baoboo.bearer_token_env_var="BAOBOO_MCP_TOKEN"",
        "-c",
        "mcp_servers.baoboo.default_tools_approval_mode="approve"",
        "-",
      ]
    `);
  });
  it("approves tool calls of the baoboo MCP server only (headless Codex cannot ask), never globally", () => {
    for (const a of [
      buildCodexArgs(codexBase),
      buildCodexArgs({ ...codexBase, threadId: "T-1" }),
    ]) {
      const overrides = a.filter((_, i) => a[i - 1] === "-c");
      expect(overrides).toContain('mcp_servers.baoboo.default_tools_approval_mode="approve"');
      for (const o of overrides.filter((x) => /approv/.test(x)))
        expect(o).toMatch(
          /^(approval_policy="never"|mcp_servers\.baoboo\.default_tools_approval_mode="approve")$/,
        );
      expect(a).not.toContain("--dangerously-bypass-approvals-and-sandbox");
      expect(a).not.toContain("--full-auto");
    }
  });
  it("later use: exec resume <thread_id>, still stdin", () => {
    const a = buildCodexArgs({ ...codexBase, threadId: "T-1" });
    expect(a.slice(0, 2)).toEqual(["exec", "resume"]);
    expect(a.slice(-2)).toEqual(["T-1", "-"]);
    expect(a).not.toContain("-C");
  });
  it("owner-driven runs use Codex's own sandbox; readonly maps to read-only", () => {
    const own = buildCodexArgs({ ...codexBase, sandbox: "own" });
    expect(own.join("|")).toContain('sandbox_mode="workspace-write"');
    const ro = buildCodexArgs({ ...codexBase, sandbox: "own", execPolicy: "readonly" });
    expect(ro.join("|")).toContain('sandbox_mode="read-only"');
  });
  it("model and extra args come before the prompt marker; the token is an env var name, never a value", () => {
    const a = buildCodexArgs({
      ...codexBase,
      model: "gpt-6-luna",
      extraArgs: ["-c", 'model_provider="openai"'],
    });
    expect(a[a.indexOf("-m") + 1]).toBe("gpt-6-luna");
    expect(a.at(-1)).toBe("-");
    expect(a).toContain('model_provider="openai"');
    expect(a.join(" ")).toContain(MCP_TOKEN_ENV);
  });
});

describe("codex output", () => {
  const out = [
    '{"type":"thread.started","thread_id":"T-9"}',
    '{"type":"item.completed","item":{"id":"i0","type":"error","message":"Model metadata not found"}}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"PRIVATE"}}',
    '{"type":"turn.completed","usage":{"input_tokens":180092,"cached_input_tokens":93568,"cache_write_input_tokens":0,"output_tokens":43,"reasoning_output_tokens":5}}',
    "not json",
  ].join("\n");
  it("takes thread id and usage; item-level warnings are not failures", () => {
    const p = parseCodexOutput(out);
    expect(p).toMatchObject({
      sessionId: "T-9",
      failed: false,
      usage: {
        input_tokens: 180092,
        output_tokens: 43,
        cached_input_tokens: 93568,
        reasoning_tokens: 5,
      },
    });
    expect(JSON.stringify(p)).not.toContain("PRIVATE");
  });
  it("turn.failed and error events are failures", () => {
    expect(
      parseCodexOutput('{"type":"turn.failed","error":{"message":"credit balance is too low"}}'),
    ).toMatchObject({ failed: true, error: "credit balance is too low" });
    expect(parseCodexOutput('{"type":"error","message":"boom"}')).toMatchObject({
      failed: true,
      error: "boom",
    });
  });
});

describe("environments", () => {
  it("a confined run only sees the basics and proxies: no credential of any tool", () => {
    const base = {
      PATH: "/bin",
      HOME: "/h",
      GITHUB_TOKEN: "g",
      AWS_SECRET_ACCESS_KEY: "a",
      ANTHROPIC_API_KEY: "k",
      OPENAI_API_KEY: "o",
      HTTPS_PROXY: "p",
      LC_ALL: "C",
    };
    expect(confinedEnv(base, "claude")).toEqual({
      PATH: "/bin",
      HOME: "/h",
      HTTPS_PROXY: "p",
      LC_ALL: "C",
    });
    expect(confinedEnv(base, "codex")).toEqual({
      PATH: "/bin",
      HOME: "/h",
      HTTPS_PROXY: "p",
      LC_ALL: "C",
    });
  });
});

describe("managed CODEX_HOME", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmp = (): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-codexhome-"));
    dirs.push(d);
    return d;
  };
  const touch = (f: string, text: string, secondsAgo = 0): void => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
    const t = new Date(Date.now() - secondsAgo * 1000);
    fs.utimesSync(f, t, t);
  };

  it("carries only auth.json over from the user's home (no config, skills or sessions)", () => {
    const user = tmp();
    const mine = path.join(tmp(), "codex");
    touch(path.join(user, "auth.json"), "AUTH");
    touch(path.join(user, "config.toml"), "mcp stuff");
    touch(path.join(user, "skills", "x.md"), "skill");
    prepareCodexHome(mine, user);
    expect(fs.readdirSync(mine)).toEqual(["auth.json"]);
    expect(fs.readFileSync(path.join(mine, "auth.json"), "utf8")).toBe("AUTH");
    expect(fs.statSync(path.join(mine, "auth.json")).mode & 0o777).toBe(0o600);
    expect(fs.statSync(mine).mode & 0o777).toBe(0o700);
  });

  it("the login moves only from the user's home to the AI's, never back", () => {
    const user = tmp();
    const mine = path.join(tmp(), "codex");
    touch(path.join(user, "auth.json"), "OLD", 100);
    prepareCodexHome(mine, user);
    touch(path.join(mine, "auth.json"), "WRITTEN IN THE RUN", 0);
    syncCodexAuthBack(mine, user);
    prepareCodexHome(mine, user);
    expect(fs.readFileSync(path.join(user, "auth.json"), "utf8")).toBe("OLD");
    touch(path.join(user, "auth.json"), "RELOGIN", -50);
    prepareCodexHome(mine, user);
    expect(fs.readFileSync(path.join(mine, "auth.json"), "utf8")).toBe("RELOGIN");
  });

  it("works without any user auth.json (API-key setups) and never invents one", () => {
    const mine = path.join(tmp(), "codex");
    prepareCodexHome(mine, path.join(tmp(), "nope"));
    expect(fs.readdirSync(mine)).toEqual([]);
    expect(userCodexHome({ CODEX_HOME: "/custom" }, "/h")).toBe("/custom");
    expect(userCodexHome({}, "/h")).toBe("/h/.codex");
  });
});

describe("outcome mapping", () => {
  const base = {
    exitCode: 0,
    timedOut: false,
    cancelled: false,
    parsed: { failed: false },
    cli: "claude",
    timeoutMinutes: 20,
  };
  it("a reply wins over everything that follows", () => {
    expect(
      mapOutcome({ ...base, recorded: "replied", exitCode: 1, parsed: { failed: true } }).outcome,
    ).toBe("replied");
    expect(mapOutcome({ ...base, recorded: "replied", timedOut: true }).outcome).toBe("replied");
  });
  it("a clean exit without a reply is no_reply; an explicit mark_handled too", () => {
    expect(mapOutcome(base)).toEqual({ outcome: "no_reply" });
    expect(mapOutcome({ ...base, recorded: "no_reply" })).toEqual({ outcome: "no_reply" });
  });
  it("timeout, spawn failure, non-zero exit and CLI-reported failure are errors", () => {
    expect(mapOutcome({ ...base, timedOut: true, exitCode: null })).toEqual({
      outcome: "error",
      error: "timed out after 20 minutes",
    });
    expect(
      mapOutcome({ ...base, exitCode: null, spawnError: "spawn claude ENOENT" }).error,
    ).toMatch(/cannot start claude/);
    expect(mapOutcome({ ...base, exitCode: 3 })).toEqual({
      outcome: "error",
      error: "claude exited with code 3",
    });
    expect(
      mapOutcome({ ...base, parsed: { failed: true, error: "credit balance is too low" } }).error,
    ).toBe("credit balance is too low");
  });
  it("a cancelled run reports nothing", () => {
    expect(mapOutcome({ ...base, cancelled: true, exitCode: null })).toEqual({});
  });
});
