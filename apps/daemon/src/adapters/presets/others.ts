// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AdapterSpecInput } from "../spec.js";
import { toolStateDirs } from "../../core/host-paths.js";
import { ASK_DENY_READS } from "../../session-bind/secret-files.js";

const ACP_POLICIES = {
  allow: { args: [], env: {} },
  readonly: { args: [], env: {} },
  confirm: { via: "acp_permission" as const, args: [], env: {} },
};
const acp = (
  name: string,
  title: string,
  bin: string,
  acp_args: string[],
  notes: string,
  extra: Partial<AdapterSpecInput> = {},
): AdapterSpecInput => ({
  name,
  title,
  transport: "acp",
  verification: "docs-only",
  notes,
  bin,
  acp_args,
  mcp: { mode: "acp" },
  policies: ACP_POLICIES,
  sandbox: { strategy: "outer" },
  ...extra,
});

export const hermes = acp(
  "hermes",
  "Hermes Agent over ACP",
  "hermes",
  ["acp"],
  "hermes acp (hermes acp --help, v0.20.2). Initialize, session/new and MCP attach + tools/list work; whether the model calls the tool is NOT verified. Uses the owner's own provider config.",
  {
    state_dirs: toolStateDirs("hermes"),
    env: { allow: ["^(HERMES_|DEEPSEEK_|OPENROUTER_|OPENAI_|ANTHROPIC_)"], set: {}, drop: [] },
  },
);

export const openclaw = acp(
  "openclaw",
  "OpenClaw over ACP (needs a running Gateway)",
  "openclaw",
  ["acp"],
  "`openclaw acp` bridges to a running Gateway. ACP operation is documented and unverified.",
  { state_dirs: toolStateDirs("openclaw"), env: { allow: ["^OPENCLAW_"], set: {}, drop: [] } },
);

export const qwenAcp = acp(
  "qwen-acp",
  "Qwen Code over ACP",
  "qwen",
  ["--acp"],
  "https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/",
  { state_dirs: toolStateDirs("qwen") },
);
export const cursorAcp = acp(
  "cursor-acp",
  "Cursor CLI over ACP",
  "cursor-agent",
  ["acp"],
  "https://cursor.com/docs/cli/acp: needs `authenticate` cursor_login; whether session/new mcpServers is honoured is unclear in the docs (its sample sends []).",
  { acp_auth_method: "cursor_login", state_dirs: toolStateDirs("cursor") },
);
export const kimiAcp = acp(
  "kimi-acp",
  "Kimi Code over ACP",
  "kimi",
  ["acp"],
  "https://moonshotai.github.io/kimi-cli/en/reference/kimi-command.html",
  { state_dirs: toolStateDirs("kimi") },
);
export const copilotAcp = acp(
  "copilot-acp",
  "GitHub Copilot CLI over ACP",
  "copilot",
  ["--acp", "--stdio"],
  "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server (public preview)",
  {
    state_dirs: toolStateDirs("copilot"),
    env: { allow: ["^(COPILOT_|GH_|GITHUB_)"], set: {}, drop: [] },
  },
);
export const gooseAcp = acp(
  "goose-acp",
  "Goose over ACP",
  "goose",
  ["acp"],
  "https://goose-docs.ai/docs/guides/goose-cli-commands; set GOOSE_DISABLE_KEYRING=1 and provider keys in env for unattended use",
  {
    state_dirs: toolStateDirs("goose"),
    env: { allow: ["^(GOOSE_|OPENAI_|ANTHROPIC_|GOOGLE_)"], set: {}, drop: [] },
  },
);
export const clineAcp = acp(
  "cline-acp",
  "Cline CLI over ACP",
  "cline",
  ["--acp"],
  "https://docs.cline.bot/cli/cli-reference",
  { state_dirs: toolStateDirs("cline") },
);

const EXTRACT_STREAM = (path: string, match?: Record<string, string>) => ({
  kind: "jsonl" as const,
  path,
  ...(match ? { match } : {}),
});

export const zcode: AdapterSpecInput = {
  name: "zcode",
  title: "ZCode (Zhipu / Z.ai)",
  transport: "cli",
  verification: "docs-only",
  notes:
    "zcode 0.16.3 --help read; not run end to end. https://zcode.z.ai/en/docs/mcp-services, https://github.com/zai-org/ZCode",
  bin: "zcode",
  base_args: ["--json", "--cwd", "{workdir}", { when: "model", args: ["--model", "{model}"] }],
  first_args: [],
  resume_args: ["--resume", "{session_id}"],
  tail_args: ["--prompt", "{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  mcp: {
    mode: "config_file",
    file: {
      path: "{workdir}/.zcode/config.json",
      format: "json",
      content: {
        mcp: {
          servers: {
            baoboo: {
              type: "http",
              url: "{mcp_url}",
              headers: { Authorization: "Bearer {mcp_token}" },
            },
          },
        },
      },
    },
  },
  output: {
    format: "json",
    session_id: { kind: "json", path: "sessionId" },
    error_message: { kind: "json", path: "error" },
  },
  policies: { allow: { args: ["--mode", "yolo"] }, readonly: { args: ["--mode", "plan"] } },
  sandbox: { strategy: "outer" },
  state_dirs: toolStateDirs("zcode"),
};

export const qwen: AdapterSpecInput = {
  name: "qwen",
  title: "Qwen Code",
  transport: "cli",
  verification: "docs-only",
  notes:
    "https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/ and /mcp/; session id field name unconfirmed",
  bin: "qwen",
  base_args: ["--output-format", "json", { when: "model", args: ["-m", "{model}"] }],
  first_args: [],
  resume_args: ["--resume", "{session_id}"],
  tail_args: [],
  prompt: { delivery: "stdin" },
  session: { mode: "agent_reported" },
  mcp: {
    mode: "config_file",
    file: {
      path: "{workdir}/.qwen/settings.json",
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
  output: { format: "json", session_id: { kind: "json", path: "[-1].session_id" } },
  policies: {
    allow: { args: ["--approval-mode", "yolo"] },
    readonly: { args: ["--approval-mode", "plan"] },
  },
  sandbox: { strategy: "outer" },
  state_dirs: toolStateDirs("qwen"),
};

export const cursor: AdapterSpecInput = {
  name: "cursor",
  title: "Cursor CLI (cursor-agent)",
  transport: "cli",
  verification: "docs-only",
  notes:
    "https://cursor.com/docs/cli/headless, /reference/output-format, https://cursor.com/docs/mcp. Needs CURSOR_API_KEY. Project MCP file .cursor/mcp.json.",
  bin: "cursor-agent",
  base_args: [
    "-p",
    "--output-format",
    "json",
    "--approve-mcps",
    { when: "model", args: ["--model", "{model}"] },
  ],
  first_args: [],
  resume_args: ["--resume", "{session_id}"],
  tail_args: ["{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  mcp: {
    mode: "config_file",
    file: {
      path: "{workdir}/.cursor/mcp.json",
      format: "json",
      content: {
        mcpServers: {
          baoboo: { url: "{mcp_url}", headers: { Authorization: "Bearer {mcp_token}" } },
        },
      },
    },
  },
  output: {
    format: "json",
    session_id: { kind: "json", path: "session_id" },
    status: { extract: { kind: "json", path: "is_error" }, ok: [false] },
  },
  policies: { allow: { args: ["--force"] }, readonly: { args: ["--mode", "plan"] } },
  sandbox: { strategy: "outer" },
  env: { allow: ["^CURSOR_"], set: {}, drop: [] },
  state_dirs: toolStateDirs("cursor"),
};

export const grok: AdapterSpecInput = {
  name: "grok",
  title: "Grok Build CLI (xAI, `grok`)",
  transport: "cli",
  verification: "docs-only",
  notes:
    "https://docs.x.ai/build/cli/headless-scripting, https://docs.x.ai/build/features/mcp-servers. No per-run MCP flag is documented: the project file <cwd>/.grok/config.toml is used. How to read the session id from output is UNKNOWN, so every wake is a fresh session (no resume).",
  bin: "grok",
  base_args: [
    "--no-auto-update",
    "--output-format",
    "json",
    { when: "model", args: ["-m", "{model}"] },
  ],
  first_args: [],
  tail_args: ["-p", "{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "none" },
  mcp: {
    mode: "config_file",
    file: {
      path: "{workdir}/.grok/config.toml",
      format: "toml",
      content: {
        mcp_servers: {
          baoboo: { url: "{mcp_url}", headers: { Authorization: "Bearer {mcp_token}" } },
        },
      },
    },
  },
  output: { format: "json" },
  policies: { allow: { args: ["--always-approve"] } },
  sandbox: { strategy: "outer" },
  state_dirs: toolStateDirs("grok"),
};

export const kimi: AdapterSpecInput = {
  name: "kimi",
  title: "Kimi Code CLI",
  transport: "cli",
  verification: "docs-only",
  notes:
    "Old Python kimi-cli reference https://moonshotai.github.io/kimi-cli/en/reference/kimi-command.html (--mcp-config-file, -p, --output-format stream-json); the successor Kimi Code CLI's flags are unconfirmed. https://www.kimi.com/code/docs/en/kimi-code-cli/customization/mcp",
  bin: "kimi",
  base_args: ["--print", "--output-format", "stream-json", "--final-message-only", "--yolo"],
  first_args: [],
  resume_args: ["--session", "{session_id}"],
  tail_args: ["-p", "{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  mcp: {
    mode: "config_file",
    args: ["--mcp-config-file", "{mcp_config}"],
    file: {
      path: "{run_dir}/kimi-mcp.json",
      format: "json",
      content: {
        mcpServers: {
          baoboo: { url: "{mcp_url}", headers: { Authorization: "Bearer {mcp_token}" } },
        },
      },
    },
  },
  output: { format: "jsonl", session_id: EXTRACT_STREAM("session_id") },
  policies: { allow: { args: [] }, readonly: { args: ["--plan"] } },
  sandbox: { strategy: "outer" },
  state_dirs: toolStateDirs("kimi"),
};

export const copilot: AdapterSpecInput = {
  name: "copilot",
  title: "GitHub Copilot CLI",
  transport: "cli",
  verification: "docs-only",
  notes:
    "https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference. --additional-mcp-config is not confirmed by the reference page; the file schema and the session id in JSONL are UNKNOWN.",
  bin: "copilot",
  base_args: ["--output-format", "json", "--no-ask-user"],
  first_args: [],
  resume_args: ["--resume", "{session_id}"],
  tail_args: ["-p", "{prompt}"],
  prompt: { delivery: "arg" },
  session: { mode: "agent_reported" },
  mcp: {
    mode: "config_file",
    args: ["--additional-mcp-config", "@{mcp_config}"],
    file: {
      path: "{run_dir}/copilot-mcp.json",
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
  output: { format: "jsonl", session_id: EXTRACT_STREAM("sessionId") },
  policies: {
    allow: { args: ["--allow-all-tools"] },
    readonly: { args: ["--deny-tool", "shell", "--deny-tool", "write"] },
  },
  sandbox: { strategy: "outer" },
  env: { allow: ["^(COPILOT_|GH_|GITHUB_)"], set: {}, drop: [] },
  state_dirs: toolStateDirs("copilot"),
};

function claudeVia(
  name: string,
  title: string,
  baseUrl: string,
  keyEnv: string,
  models: Record<string, string>,
  notes: string,
): AdapterSpecInput {
  return {
    name,
    title,
    transport: "cli",
    verification: "verified-stand-in",
    notes,
    bin: "claude",
    base_args: ["-p", "--output-format", "json", { when: "model", args: ["--model", "{model}"] }],
    first_args: ["--session-id", "{session_id}"],
    resume_args: ["--resume", "{session_id}"],
    tail_args: [],
    prompt: { delivery: "stdin" },
    session: { mode: "client_generated" },
    missing_session_regex: "no conversation found",
    mcp: {
      mode: "config_file",
      args: [
        "--mcp-config",
        "{mcp_config}",
        "--strict-mcp-config",
        "--permission-prompt-tool",
        "{approve_tool}",
        "--allowedTools=mcp__baoboo__*",
        "--setting-sources",
        "",
        { when: "!others", args: ["--settings", JSON.stringify({ disableAllHooks: true })] },
        {
          when: "others",
          args: [
            "--settings",
            JSON.stringify({
              disableAllHooks: true,
              permissions: { deny: ASK_DENY_READS, ask: ["Grep", "Glob"] },
            }),
          ],
        },
      ],
      file: {
        path: "{run_dir}/mcp.json",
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
      session_id: { kind: "json", path: "session_id" },
      usage: {
        input_tokens: { kind: "json", path: "usage.input_tokens" },
        output_tokens: { kind: "json", path: "usage.output_tokens" },
        cached_input_tokens: { kind: "json", path: "usage.cache_read_input_tokens" },
        cost_usd: { kind: "json", path: "total_cost_usd" },
      },
      status: { extract: { kind: "json", path: "is_error" }, ok: [false] },
      error_message: { kind: "json", path: "result" },
    },
    policies: {
      allow: { args: ["--permission-mode", "acceptEdits"] },
      readonly: { args: ["--permission-mode", "default", "--tools", "Read,Grep,Glob"] },
      confirm: { via: "approve_tool", args: ["--permission-mode", "default"] },
    },
    sandbox: { strategy: "outer" },
    env: {
      allow: ["^(CLAUDE_CONFIG_DIR|API_TIMEOUT_MS)$"],
      set: {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_AUTH_TOKEN: `{env:${keyEnv}}`,
        CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1",
        MCP_TOOL_TIMEOUT: "3900000",
        ...models,
      },
      drop: ["^ANTHROPIC_API_KEY$"],
    },
    state_dirs: toolStateDirs("claude"),
  };
}

export const claudeGlm = claudeVia(
  "claude-glm",
  "Claude Code on GLM (Z.ai Coding Plan)",
  "https://api.z.ai/api/anthropic",
  "ZAI_API_KEY",
  {
    ANTHROPIC_DEFAULT_SONNET_MODEL: "glm-5.3",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "glm-5.3",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-5.3-flash",
    API_TIMEOUT_MS: "3000000",
  },
  "https://docs.z.ai/devpack/tool/claude. Mainland endpoint: https://open.bigmodel.cn/api/anthropic. Model names differ between Z.ai pages (glm-5.3 / glm-5.2): override with `model:` or a user adapter.",
);
export const claudeKimi = claudeVia(
  "claude-kimi",
  "Claude Code on Kimi (Moonshot)",
  "https://api.kimi.ai/coding/",
  "KIMI_API_KEY",
  {
    ANTHROPIC_DEFAULT_SONNET_MODEL: "k3.1-pro",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "k3.1-pro",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "k3.1-pro",
  },
  "https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html; the docs also mention api.kimi.com/coding/: unconfirmed which host is current.",
);
export const claudeDeepseek = claudeVia(
  "claude-deepseek",
  "Claude Code on DeepSeek",
  "https://api.deepseek.com/anthropic",
  "DEEPSEEK_API_KEY",
  {
    ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-v4-pro",
    ANTHROPIC_DEFAULT_OPUS_MODEL: "deepseek-v4-pro",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: "deepseek-v4-flash",
  },
  "DeepSeek's Anthropic-compatible endpoint (secondary source); model names vary between pages.",
);
