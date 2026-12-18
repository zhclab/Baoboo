// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { KEYCHAIN_DIR, toolStateDirs } from "../../core/host-paths.js";
import { AGY_SIGN_IN_PROMPT } from "../../headless/no-browser.js";
import type { AdapterSpecInput } from "../spec.js";

const AGY_KEYCHAIN = {
  path: KEYCHAIN_DIR,
  failure_regex:
    "log ?in|sign ?in|not authenticated|authenticate|unauthori[sz]ed|credentials|oauth",
  reason: `agy could not sign in: it reads its Google login from ${KEYCHAIN_DIR}, which Baoboo keeps closed to a protected run. Messages from friends never get that read, so agy cannot answer them on this computer.`,
};

export const agy: AdapterSpecInput = {
  name: "agy",
  title: "Antigravity CLI (agy)",
  transport: "cli",
  verification: "verified-real-run",
  notes: "agy 1.5.5 checked; docs: https://antigravity.google/docs/cli",
  bin: "agy",
  base_args: [
    "--gemini_dir={run_dir}/gemini",
    "--output-format",
    "json",
    { when: "model", args: ["--model", "{model}"] },
  ],
  first_args: [],
  resume_args: ["--conversation", "{session_id}"],
  tail_args: ["-p={prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  missing_session_regex: "conversation .*not found|no such conversation|unknown conversation",
  seed: [
    {
      from: "{managed_home}/agy-state",
      to: "{run_dir}/gemini/antigravity-cli",
      create: true,
    },
  ],
  mcp: {
    mode: "config_file",
    file: {
      path: "{run_dir}/gemini/config/mcp_config.json",
      format: "json",
      content: {
        mcpServers: {
          baoboo: {
            type: "http",
            url: "{mcp_url}",
            headers: { Authorization: "Bearer {mcp_token}" },
          },
        },
      },
    },
  },
  output: {
    format: "json",
    session_id: { kind: "json", path: "conversation_id" },
    usage: {
      input_tokens: { kind: "json", path: "usage.input_tokens" },
      output_tokens: { kind: "json", path: "usage.output_tokens" },
      cached_input_tokens: { kind: "json", path: "usage.cache_read_tokens" },
      reasoning_tokens: { kind: "json", path: "usage.thinking_tokens" },
    },
    status: { extract: { kind: "json", path: "status" }, ok: ["SUCCESS"] },
  },
  sign_in: { prompt_regex: AGY_SIGN_IN_PROMPT },
  policies: {
    allow: { args: ["--dangerously-skip-permissions"] },
    readonly: { args: ["--mode", "plan"] },
  },
  sandbox: { strategy: "outer" },
  env: { allow: ["^(GEMINI_|GOOGLE_|AGY_|ANTIGRAVITY_|XDG_)"] },
  state_dirs: toolStateDirs("antigravity_print"),
  opt_in_read_dirs: [AGY_KEYCHAIN],
};

export const agyAcp: AdapterSpecInput = {
  name: "agy-acp",
  title: "Antigravity CLI over ACP",
  transport: "acp",
  verification: "verified-real-run",
  notes:
    "`agy acp`; wake verified (agy 1.5.5): mcpServers in session/new is honoured (agy omits mcpCapabilities), session/load resumes.",
  bin: "agy",
  acp_args: ["acp"],
  mcp: { mode: "acp" },
  policies: { allow: { args: [] }, readonly: { args: [] }, confirm: { via: "acp_permission" } },
  sandbox: { strategy: "outer" },
  env: { allow: ["^(GEMINI_|GOOGLE_|AGY_|ANTIGRAVITY_|XDG_)"] },
  state_dirs: toolStateDirs("antigravity"),
  opt_in_read_dirs: [AGY_KEYCHAIN],
};
