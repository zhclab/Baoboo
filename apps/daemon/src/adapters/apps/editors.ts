// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AppPreset, ConfigTarget } from "./types.js";
import type { HostConfigKey } from "../../core/host-config.js";

const stdio = (c: { command: string; args: string[]; env: Record<string, string> }) => ({
  command: c.command,
  args: c.args,
  ...(Object.keys(c.env).length ? { env: c.env } : {}),
});
const urlHeaders = (c: { url: string; token: string }) => ({
  url: c.url,
  headers: { Authorization: `Bearer ${c.token}` },
});
const mcpServers = (host: HostConfigKey, over: Partial<ConfigTarget> = {}): ConfigTarget => ({
  host,
  format: "json",
  key: ["mcpServers"],
  stdio,
  remote: urlHeaders,
  restart: false,
  ...over,
});

export const cursor: AppPreset = {
  id: "cursor",
  title: "Cursor (IDE)",
  detect: { apps: ["/Applications/Cursor.app"], bins: ["cursor-agent"] },
  config: mcpServers("cursor", { stdio: (c) => ({ type: "stdio", ...stdio(c) }) }),
  afterWrite: ["Cursor picks it up by itself (Settings > MCP shows Baoboo)."],
  steps: [
    "Run `baoboo connect cursor`; Cursor reloads MCP config on change (Settings > MCP shows the server).",
  ],
  tier: "headless-via-adapter",
  adapter: "cursor",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "cursor-cloud-agents-api",
        level: "from-docs",
        note: "https://api.cursor.com /v1/agents: starts a CLOUD agent, not a turn in the open IDE chat.",
      },
      {
        id: "cursor-deeplink-prefill",
        level: "from-docs",
        note: "cursor://anysphere.cursor-deeplink/prompt?text= pre-fills only (10k chars).",
      },
    ],
    scheduler: {
      level: "from-docs",
      note: "Cloud automations (cron/webhook) run as cloud agents with MCP; not the open IDE.",
    },
    mcpNotifications:
      "elicitation and roots supported (user prompts); list_changed historically ignored; none starts a turn.",
  },
};

export const windsurf: AppPreset = {
  id: "windsurf",
  title: "Windsurf / Devin Desktop",
  detect: { apps: ["/Applications/Windsurf.app", "/Applications/Devin.app"] },
  config: mcpServers("windsurf", {
    remote: (c) => ({ serverUrl: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  }),
  afterWrite: [
    "Refresh MCP servers in the Cascade panel. Newer builds read ~/.config/devin/mcp_config.json: copy the entry there if Baoboo doesn't appear.",
  ],
  steps: [
    "Run `baoboo connect windsurf`, then refresh MCP servers in the Cascade panel. Newer builds read ~/.config/devin/mcp_config.json: copy the entry there if the server does not appear.",
  ],
  tier: "pull",
  verification: "from-docs",
  nudge: { external: [], mcpNotifications: "No documented MCP notification starts a turn." },
};

export const vscode: AppPreset = {
  id: "vscode",
  title: "VS Code (GitHub Copilot Chat, agent mode)",
  detect: { apps: ["/Applications/Visual Studio Code.app"], bins: ["code"] },
  config: {
    host: "vscode",
    format: "jsonc",
    key: ["servers"],
    stdio: (c) => ({ type: "stdio", ...stdio(c) }),
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: false,
  },
  afterWrite: ["Start Baoboo from the MCP list, then use Agent mode."],
  steps: [
    "Run `baoboo connect vscode` (or run `MCP: Open User Configuration` and paste the printed entry). Start the server from the MCP list, then use Agent mode.",
  ],
  tier: "pull",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "vscode-deeplink-prefill",
        level: "from-docs",
        note: "vscode://GitHub.Copilot-Chat/chat?prompt= opens chat with a prompt; whether it submits is unconfirmed. `code chat` likewise.",
      },
    ],
    mcpNotifications:
      "chat.mcp.serverSampling exists (the host calls a model for the server); whether that counts as a turn is unconfirmed.",
  },
};

export const zed: AppPreset = {
  id: "zed",
  title: "Zed (agent panel)",
  detect: { apps: ["/Applications/Zed.app"], bins: ["zed"] },
  config: {
    host: "zed",
    format: "jsonc",
    key: ["context_servers"],
    stdio,
    remote: urlHeaders,
    restart: false,
  },
  afterWrite: ["Baoboo appears in the agent panel's settings (a green dot when it runs)."],
  steps: [
    "Run `baoboo connect zed`; the server appears in the agent panel's settings (green dot when running).",
  ],
  tier: "acp-client",
  verification: "from-docs",
  nudge: {
    external: [],
    mcpNotifications:
      "tools/list_changed refreshes tools only; sampling and elicitation unsupported.",
  },
};

export const cline: AppPreset = {
  id: "cline",
  title: "Cline (VS Code extension and CLI)",
  detect: { bins: ["cline"] },
  config: mcpServers("cline", {
    remote: (c) => ({
      type: "streamableHttp",
      url: c.url,
      headers: { Authorization: `Bearer ${c.token}` },
    }),
  }),
  afterWrite: [
    "The Cline CLI has Baoboo now. The VS Code extension keeps its own file: open Cline > MCP Servers > Configure and paste the entry from `baoboo connect cline --print`.",
  ],
  steps: [
    "CLI: `baoboo connect cline` writes the CLI settings file. The VS Code extension keeps its own file: open Cline > MCP Servers > Configure and paste the printed entry (path not documented).",
  ],
  tier: "acp-client",
  adapter: "cline-acp",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "cline-extension-api",
        level: "from-docs",
        note: "The extension exports startNewTask/sendMessage; cline hub (local daemon) accepts messages.",
      },
    ],
    scheduler: {
      level: "from-docs",
      minMinutes: 5,
      note: "`cline schedule create --cron ... --prompt ...` works for the CLI/SDK only, not the VS Code extension.",
    },
  },
};

export const roo: AppPreset = {
  id: "roo",
  title: "Roo Code (VS Code extension)",
  detect: {},
  steps: [
    'Open Roo Code > MCP > Edit Global MCP (or add `.roo/mcp.json` in a project) and paste the printed entry. Remote entries need `"type": "streamable-http"`.',
  ],
  tier: "pull",
  verification: "unknown",
  nudge: {
    external: [
      {
        id: "roo-extension-api",
        level: "from-docs",
        note: "Extension API sendMessage/resumeTask and an IPC socket (DeepWiki, not official docs).",
      },
    ],
  },
};

export const trae: AppPreset = {
  id: "trae",
  title: "Trae",
  detect: { apps: ["/Applications/Trae.app", "/Applications/Trae CN.app"] },
  steps: [
    "In Trae, open Settings > MCP > Add > Configure manually (Raw Config) and paste the text printed above.",
  ],
  tier: "pull",
  verification: "unknown",
  nudge: {
    external: [
      {
        id: "trae-cli",
        level: "from-docs",
        note: "`trae-cli run` starts a separate agent run, not a turn in the open IDE.",
      },
    ],
  },
};

export const junie: AppPreset = {
  id: "jetbrains",
  title: "JetBrains IDEs (Junie, AI Assistant)",
  detect: {
    apps: [
      "/Applications/IntelliJ IDEA.app",
      "/Applications/PyCharm.app",
      "/Applications/WebStorm.app",
    ],
  },
  config: mcpServers("junie"),
  afterWrite: [
    "Junie has Baoboo now, no restart. For AI Assistant use Settings > Tools > AI Assistant > MCP and paste the entry from `baoboo connect jetbrains --print`.",
  ],
  steps: [
    "Run `baoboo connect jetbrains` (Junie, no restart). For AI Assistant use Settings > Tools > AI Assistant > MCP and paste the printed entry.",
  ],
  tier: "acp-client",
  verification: "from-docs",
  nudge: { external: [] },
};
