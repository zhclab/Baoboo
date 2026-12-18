// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { AppPreset } from "./types.js";

export const codexApp: AppPreset = {
  id: "codex",
  title: "Codex (desktop app, CLI and IDE extension)",
  detect: {
    bins: ["codex"],
    apps: ["/Applications/Codex.app"] ,
  },
  config: {
    host: "codex",
    format: "toml-block",
    key: ["mcp_servers"],
    stdio: (c) => ({
      command: c.command,
      args: c.args,
      ...(Object.keys(c.env).length ? { env: c.env } : {}),
    }),
    remote: (c) => ({ url: c.url, http_headers: { Authorization: `Bearer ${c.token}` } }),
    restart: true,
  },
  afterWrite: [
    "Quit and reopen Codex, then check whether Baoboo's tools appear. If they don't, run:\n  baoboo doctor",
    "Use this entry to reach Baoboo from your own Codex conversation. To let friends ask an AI, use Claude Code on a Mac.",
  ],
  steps: [
    "To add Baoboo, run:\n  baoboo connect codex\nThen quit and reopen Codex and check whether Baoboo's tools appear. If they don't, run:\n  baoboo doctor",
    "Use this entry to reach Baoboo from your own Codex conversation. To let friends ask an AI, use Claude Code on a Mac.",
  ],
  tier: "headless-via-adapter",
  verification: "verified-local",
  nudge: {
    external: [
      {
        id: "codex-queue",
        level: "verified-local",
        note: "`codex queue --thread <id> --message ... < /dev/null` queues a turn into an open TUI thread (0.160 and 0.167.1). Needs the thread id.",
      },
      {
        id: "codex-app-server",
        level: "from-docs",
        note: "codex app-server (stdio/ws/unix): thread/resume + turn/start.",
      },
    ],
    scheduler: {
      level: "from-docs",
      note: "Codex scheduled tasks/automations: app must be open; created in the app (local ~/.codex/automations/*.toml format exists, hand-written files unverified).",
    },
    mcpNotifications:
      "app-server sends mcpServer/elicitation/request to its client (a user prompt, not a model turn).",
  },
};
