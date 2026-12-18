// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AppPreset } from "./types.js";

const stdio = (c: { command: string; args: string[]; env: Record<string, string> }) => ({
  command: c.command,
  args: c.args,
  ...(Object.keys(c.env).length ? { env: c.env } : {}),
});

export const lmstudio: AppPreset = {
  id: "lmstudio",
  title: "LM Studio",
  detect: { apps: ["/Applications/LM Studio.app"] },
  config: {
    host: "lmstudio",
    format: "json",
    key: ["mcpServers"],
    stdio,
    remote: (c) => ({ url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: false,
  },
  afterWrite: [
    "Done: Baoboo is in LM Studio's mcp.json (Program > Install > Edit mcp.json shows it). LM Studio's chat can call the tools when you ask.",
  ],
  steps: [
    "Run `baoboo connect lmstudio` (or Program > Install > Edit mcp.json). LM Studio's chat can then call the tools when you ask.",
  ],
  tier: "pull",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "lmstudio-rest",
        level: "from-docs",
        note: "REST on localhost:1234 starts new completions, not a turn in an open chat.",
      },
    ],
  },
};

export const warp: AppPreset = {
  id: "warp",
  title: "Warp (agent mode)",
  detect: { apps: ["/Applications/Warp.app"] },
  config: {
    host: "warp",
    format: "json",
    key: ["mcpServers"],
    stdio,
    remote: (c) => ({ url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: false,
  },
  steps: ["Then just ask in Warp's agent mode: it can use Baoboo now."],
  tier: "pull",
  verification: "from-docs",
  nudge: {
    external: [],
    scheduler: {
      level: "from-docs",
      note: "`oz schedule create --cron ... --prompt ... [--mcp ...]` runs in Warp's cloud, not the local app.",
    },
  },
};

export const codebuddy: AppPreset = {
  id: "codebuddy",
  title: "CodeBuddy",
  detect: { apps: ["/Applications/CodeBuddy.app"] },
  config: {
    host: "codebuddy",
    format: "json",
    key: ["mcpServers"],
    stdio: (c) => ({ type: "stdio", ...stdio(c) }),
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: false,
  },
  steps: [
    "Open a new CodeBuddy conversation and check for Baoboo's tools. If they are missing, run `baoboo connect codebuddy --print` to see the entry.",
  ],
  tier: "pull",
  verification: "from-docs",
  nudge: { external: [] },
};

export const jan: AppPreset = {
  id: "jan",
  title: "Jan",
  detect: { apps: ["/Applications/Jan.app"] },
  config: {
    host: "jan",
    format: "json",
    key: ["mcpServers"],
    stdio,
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: true,
  },
  steps: [
    "If Baoboo doesn't show up in Jan, add it by hand in Jan's Settings > MCP Servers. To see what to add, run:\n  baoboo connect jan --print",
  ],
  tier: "pull",
  verification: "unknown",
  nudge: {
    external: [
      {
        id: "jan-local-api",
        level: "from-docs",
        note: "API on 127.0.0.1:1337 and `jan cli agent run`; experimental `jan acp` (JAN_EXPERIMENTAL_ACP=1).",
      },
    ],
  },
};

const uiOnly = (
  id: string,
  title: string,
  app: string,
  steps: string[],
  nudge: AppPreset["nudge"] = { external: [] },
  v: AppPreset["verification"] = "from-docs",
  unavailable = false,
): AppPreset => ({
  id,
  title,
  detect: { apps: [app] },
  steps,
  ...(unavailable ? { unavailable } : {}),
  tier: "pull",
  verification: v,
  nudge,
});

export const cherry = uiOnly(
  "cherry-studio",
  "Cherry Studio",
  "/Applications/Cherry Studio.app",
  [
    "In Cherry Studio, open Settings > MCP Servers > Add > Import from JSON and paste the text printed above.",
  ],
  {
    external: [
      {
        id: "cherry-local-api",
        level: "from-docs",
        note: "127.0.0.1:23333 OpenAI-style API starts new completions, not a turn in an open chat.",
      },
    ],
    scheduler: {
      level: "unknown",
      note: "CherryClaw cron/interval tasks (PR #13359): shipped version and MCP use unknown.",
    },
  },
);
export const chatgptDesktop = uiOnly(
  "chatgpt-desktop",
  "ChatGPT desktop (classic chat app)",
  "/Applications/ChatGPT.app",
  [
    "This app can't connect to Baoboo in this release. Run `baoboo connect --list` for local options.",
    "If the ChatGPT app on this Mac turns out to be the Codex app, connect it this way instead:\n  baoboo connect codex",
  ],
  {
    external: [],
    scheduler: {
      level: "from-docs",
      note: "ChatGPT Tasks (web, about hourly at best); not documented to call custom MCP tools.",
    },
  },
  "from-docs",
  true,
);
export const doubao = uiOnly(
  "doubao",
  "Doubao (desktop)",
  "/Applications/Doubao.app",
  [
    "This app can't connect to Baoboo in this release. Run `baoboo connect --list` for local options.",
  ],
  undefined,
  "from-docs",
  true,
);
export const qwenChat = uiOnly(
  "qwen-desktop",
  "Tongyi / Qwen desktop",
  "/Applications/Qwen.app",
  [
    "Baoboo doesn't know where Qwen's desktop chat keeps its settings, so it can't connect it yet. Qwen Code works, though:\n  baoboo connect qwen-code",
  ],
  { external: [] },
  "unknown",
);
export const deepseek = uiOnly(
  "deepseek",
  "DeepSeek clients",
  "/Applications/DeepSeek.app",
  [
    "DeepSeek has no desktop app of its own for Baoboo to connect. To pick another app, see the list:\n  baoboo connect --list",
  ],
  { external: [] },
  "unknown",
);
export const zhipuChat = uiOnly(
  "zhipu-chat",
  "Zhipu Qingyan / AutoGLM desktop",
  "/Applications/AutoGLM.app",
  ["Zhipu's desktop app has no way in for Baoboo. ZCode works instead:\n  baoboo connect zcode"],
  { external: [] },
  "unknown",
);
export const msty = uiOnly("msty", "Msty Studio", "/Applications/MstyStudio.app", [
  "In Msty, open Toolbox > Add Tool and paste the text printed above.",
]);
export const chatbox = uiOnly(
  "chatbox",
  "Chatbox",
  "/Applications/Chatbox.app",
  [
    "In Chatbox, open Settings > MCP, add a server and fill in the command and arguments printed above.",
  ],
  { external: [] },
  "unknown",
);
export const raycast = uiOnly(
  "raycast",
  "Raycast AI",
  "/Applications/Raycast.app",
  [
    "In Raycast, open Settings > AI > Model Context Protocol, add a server and fill in the command and arguments printed above.",
  ],
  {
    external: [
      {
        id: "raycast-deeplink",
        level: "from-docs",
        note: "raycast:// deeplinks ask the user to confirm.",
      },
    ],
    scheduler: {
      level: "from-docs",
      minMinutes: 60,
      note: "AI automations (hourly to daily, custom cron if AI-created) run an AI Chat message with MCP; Raycast must be open and the Mac awake; max 20.",
    },
  },
);
export const perplexity = uiOnly(
  "perplexity",
  "Perplexity (Mac app)",
  "/Applications/Perplexity.app",
  [
    "In Perplexity, open Plugins > Add custom and fill in the command and arguments printed above. Perplexity may ask you to install its small helper first.",
  ],
);
export const webChats = {
  id: "web-chats",
  title: "Web chat products (claude.ai, chatgpt.com, Kimi web, ...)",
  detect: {},
  steps: [
    "Baoboo can't connect to AI chats in a web browser yet. Pick an app on your computer instead:\n  baoboo connect --list",
  ],
  tier: "pull" as const,
  verification: "unknown" as const,
  nudge: { external: [] },
  webOnly: true,
} satisfies AppPreset;
