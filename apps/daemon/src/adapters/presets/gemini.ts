// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AdapterSpecInput } from "../spec.js";
import { toolStateDirs } from "../../core/host-paths.js";

const STATE = toolStateDirs("gemini");

export const gemini: AdapterSpecInput = {
  name: "gemini",
  title: "Gemini CLI",
  transport: "cli",
  verification: "docs-only",
  notes:
    "gemini 0.58.0 --help checked; a run needs a Google login the server accepts. https://geminicli.com/docs/cli/headless/",
  bin: "gemini",
  base_args: ["--skip-trust", "-o", "json", { when: "model", args: ["-m", "{model}"] }],
  first_args: ["--session-id", "{session_id}"],
  resume_args: ["--resume", "{session_id}"],
  tail_args: [],
  prompt: { delivery: "stdin" },
  session: { mode: "client_generated" },
  missing_session_regex: "no (previous )?sessions? found|session .* not found",
  mcp: {
    mode: "config_file",
    file: {
      path: "{workdir}/.gemini/settings.json",
      format: "json",
      content: {
        mcpServers: {
          baoboo: {
            httpUrl: "{mcp_url}",
            headers: { Authorization: "Bearer {mcp_token}" },
            trust: true,
          },
        },
      },
    },
  },
  output: {
    format: "json",
    usage: {
      input_tokens: { kind: "json", path: "stats.models.*.tokens.prompt" },
    },
    error_message: { kind: "json", path: "error.message" },
  },
  policies: {
    allow: { args: ["--approval-mode", "yolo"] },
    readonly: { args: ["--approval-mode", "plan"] },
  },
  sandbox: { strategy: "outer" },
  env: { allow: ["^(GEMINI_|GOOGLE_|XDG_)"], set: { GEMINI_CLI_TRUST_WORKSPACE: "true" } },
  state_dirs: STATE,
};

export const geminiAcp: AdapterSpecInput = {
  name: "gemini-acp",
  title: "Gemini CLI over ACP",
  transport: "acp",
  verification: "docs-only",
  notes: "`gemini --acp` (gemini --help); https://geminicli.com/docs/cli/acp-mode/",
  bin: "gemini",
  acp_args: ["--acp"],
  mcp: { mode: "acp" },
  policies: {
    allow: { args: [], env: {} },
    readonly: { args: [], env: {} },
    confirm: { via: "acp_permission", args: [], env: {} },
  },
  sandbox: { strategy: "outer" },
  env: { allow: ["^(GEMINI_|GOOGLE_|XDG_)"], set: { GEMINI_CLI_TRUST_WORKSPACE: "true" } },
  state_dirs: STATE,
};
