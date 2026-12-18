// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AdapterSpecInput } from "../spec.js";
import { toolStateDirs } from "../../core/host-paths.js";

const MCP_CONFIG = {
  $schema: "https://opencode.ai/config.json",
  mcp: {
    baoboo: {
      type: "remote",
      url: "{mcp_url}",
      headers: { Authorization: "Bearer {mcp_token}" },
      enabled: true,
    },
  },
};

const JSONL_USAGE = (path: string) => ({
  kind: "jsonl" as const,
  match: { type: "step_finish" },
  path,
  pick: "sum" as const,
});

export const opencode: AdapterSpecInput = {
  name: "opencode",
  title: "OpenCode",
  transport: "cli",
  verification: "verified-stand-in",
  notes:
    "opencode 1.18.21; real binary + stand-in model endpoint. Docs: https://opencode.ai/docs/cli/",
  bin: "opencode",
  base_args: ["run", "--format", "json", { when: "model", args: ["-m", "{model}"] }],
  first_args: [],
  resume_args: ["-s", "{session_id}"],
  tail_args: ["--", "{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  missing_session_regex: "session not found|no session|NotFoundError",
  mcp: {
    mode: "config_file",
    env: { OPENCODE_CONFIG: "{mcp_config}", OPENCODE_DISABLE_AUTOUPDATE: "1" },
    file: { path: "{run_dir}/opencode.json", format: "json", content: MCP_CONFIG },
  },
  output: {
    format: "jsonl",
    session_id: { kind: "jsonl", path: "sessionID", pick: "first" },
    usage: {
      input_tokens: JSONL_USAGE("part.tokens.input"),
      output_tokens: JSONL_USAGE("part.tokens.output"),
      cached_input_tokens: JSONL_USAGE("part.tokens.cache.read"),
      reasoning_tokens: JSONL_USAGE("part.tokens.reasoning"),
      cost_usd: JSONL_USAGE("part.cost"),
    },
    error_message: { kind: "jsonl", match: { type: "error" }, path: "error.data.message" },
  },
  policies: {
    allow: { args: [], env: {} },
    readonly: {
      args: [],
      env: { OPENCODE_PERMISSION: '{"edit":"deny","bash":"deny","webfetch":"deny"}' },
    },
  },
  sandbox: { strategy: "outer" },
  env: {
    allow: ["^(OPENCODE_|OPENAI_|ANTHROPIC_|OPENROUTER_|ZAI_|XDG_)"],
    set: { XDG_CONFIG_HOME: "{managed_home}/xdg-config" },
  },
  state_dirs: toolStateDirs("opencode"),
};

export const opencodeAcp: AdapterSpecInput = {
  name: "opencode-acp",
  title: "OpenCode over ACP",
  transport: "acp",
  verification: "docs-only",
  notes: "`opencode acp` (opencode --help); https://opencode.ai/docs/acp/",
  bin: "opencode",
  acp_args: ["acp"],
  mcp: { mode: "acp" },
  policies: {
    allow: { args: [], env: {} },
    readonly: { args: [], env: {} },
    confirm: { via: "acp_permission", args: [], env: {} },
  },
  sandbox: { strategy: "outer" },
  env: {
    allow: ["^(OPENCODE_|OPENAI_|ANTHROPIC_|OPENROUTER_|ZAI_|XDG_)"],
    set: { XDG_CONFIG_HOME: "{managed_home}/xdg-config" },
  },
  state_dirs: toolStateDirs("opencode"),
};
