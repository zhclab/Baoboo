// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AppPreset, ConfigTarget } from "./types.js";
import type { HostConfigKey } from "../../core/host-config.js";

const stdio = (c: { command: string; args: string[]; env: Record<string, string> }) => ({
  command: c.command,
  args: c.args,
  ...(Object.keys(c.env).length ? { env: c.env } : {}),
});
const json = (
  host: HostConfigKey,
  key: string[],
  over: Partial<ConfigTarget> = {},
): ConfigTarget => ({
  host,
  format: "json",
  key,
  stdio,
  remote: (c) => ({ url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  restart: false,
  ...over,
});

export const zcode: AppPreset = {
  id: "zcode",
  title: "ZCode desktop app and CLI",
  detect: { apps: ["/Applications/ZCode.app"], bins: ["zcode"] },
  config: json("zcode", ["mcp", "servers"], {
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  }),
  afterWrite: [
    "The CLI has Baoboo now. In the desktop app, use Settings > MCP Servers and paste the entry from `baoboo connect zcode --print`. Servers connect when a session starts: open a new session.",
    "ZCode needs a model provider of its own: the CLI refuses to run until ~/.zcode/cli/config.json has one (the desktop app keeps it separately).",
  ],
  steps: [
    "Run `baoboo connect zcode` (writes the CLI user config), or in the desktop app use Settings > MCP Servers and paste the URL/command. Servers connect when a session starts: open a new session.",
    "ZCode needs a model provider of its own: the CLI refuses to run until ~/.zcode/cli/config.json has one (the desktop app keeps it separately).",
  ],
  tier: "headless-via-adapter",
  adapter: "zcode",
  verification: "verified-local",
  nudge: {
    external: [
      {
        id: "zcode-app-server",
        level: "from-docs",
        note: "`zcode app-server --stdio` (ZCode Protocol) and `zcode -p`: start NEW runs; Remote Control is phone-only; Bot Channel (WeChat/Feishu) forwards into an existing session, desktop-must-run unknown.",
      },
    ],
    scheduler: {
      level: "from-docs",
      note: "Automations (hourly...custom, max 20), app open and awake, UI only; MCP use inside a task unknown.",
    },
  },
};

export const kimi: AppPreset = {
  id: "kimi",
  title: "Kimi Code CLI and Kimi desktop",
  detect: { apps: ["/Applications/Kimi.app"], bins: ["kimi"] },
  config: json("kimi", ["mcpServers"]),
  steps: [
    "Open a new Kimi conversation and check for Baoboo's tools. If they are missing, run `baoboo connect kimi --print` to see the entry.",
  ],
  tier: "headless-via-adapter",
  adapter: "kimi",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "kimi-web-api",
        level: "from-docs",
        note: "`kimi web` serves REST/WebSocket on :58627 with a bearer token; driving an existing session through it is unconfirmed.",
      },
    ],
    scheduler: {
      level: "from-docs",
      note: "Desktop sidebar scheduled tasks (daily/weekly/monthly/once), app open; CLI has session-bound Cron tools.",
    },
  },
};

export const antigravity: AppPreset = {
  id: "antigravity",
  title: "Antigravity (agy CLI and IDE)",
  detect: { apps: ["/Applications/Antigravity.app"], bins: ["agy"] },
  config: json("antigravity", ["mcpServers"], {
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  }),
  steps: [
    "Open a new Antigravity conversation and check for Baoboo's tools. If they are missing, run `baoboo connect antigravity --print` to see the entry.",
  ],
  tier: "headless-via-adapter",
  adapter: "agy",
  verification: "verified-local",
  nudge: {
    external: [],
    scheduler: {
      level: "from-docs",
      note: "agy /schedule and App Automations exist (jitter up to 10% of the interval, max 15 min); minimum interval and MCP use unknown.",
    },
  },
};

export const geminiCli: AppPreset = {
  id: "gemini-cli",
  title: "Gemini CLI",
  detect: { bins: ["gemini"] },
  config: json("gemini", ["mcpServers"], {
    remote: (c) => ({ httpUrl: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  }),
  steps: [
    "If Gemini CLI says your personal account sign-in no longer works, use Antigravity instead:\n  baoboo connect antigravity",
  ],
  tier: "headless-via-adapter",
  adapter: "gemini",
  verification: "verified-local",
  nudge: { external: [] },
};

export const opencode: AppPreset = {
  id: "opencode",
  title: "OpenCode",
  detect: { bins: ["opencode"] },
  config: {
    host: "opencode",
    format: "jsonc",
    key: ["mcp"],
    stdio: (c) => ({
      type: "local",
      command: [c.command, ...c.args],
      enabled: true,
      ...(Object.keys(c.env).length ? { environment: c.env } : {}),
    }),
    remote: (c) => ({
      type: "remote",
      url: c.url,
      headers: { Authorization: `Bearer ${c.token}` },
      enabled: true,
    }),
    restart: false,
  },
  steps: ["Then just ask in OpenCode: it can use Baoboo now."],
  tier: "headless-via-adapter",
  adapter: "opencode",
  verification: "verified-local",
  nudge: {
    external: [
      {
        id: "opencode-http",
        level: "verified-local",
        note: "TUI started with --port: POST /session/:id/message shows live in the TUI (transport verified). Needs the session id.",
      },
    ],
  },
};

export const qwenCode: AppPreset = {
  id: "qwen-code",
  title: "Qwen Code",
  detect: { bins: ["qwen"] },
  config: json("qwen", ["mcpServers"], {
    remote: (c) => ({ httpUrl: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
  }),
  afterWrite: ["Restart the session to load it."],
  steps: ["Run `baoboo connect qwen-code`; restart the session."],
  tier: "headless-via-adapter",
  adapter: "qwen",
  verification: "from-docs",
  nudge: { external: [] },
};
