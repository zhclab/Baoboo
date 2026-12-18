// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { hasConfirmationWindow, ownUseOnlySentence } from "../../core/linux-limit.js";
import type { AppPreset } from "./types.js";

const std = (c: { command: string; args: string[]; env: Record<string, string> }) => ({
  command: c.command,
  args: c.args,
  ...(Object.keys(c.env).length ? { env: c.env } : {}),
});

export const claudeDesktop: AppPreset = {
  id: "claude-desktop",
  title: "Claude Desktop (chat and Cowork)",
  detect: { apps: ["/Applications/Claude.app"] },
  config: {
    host: "claudeDesktop",
    format: "json",
    key: ["mcpServers"],
    stdio: std,
    restart: true,
  },
  afterWrite: [
    "Quit and reopen Claude Desktop, then check for Baoboo's tools. If they're missing, run `baoboo connect claude-desktop --print` and check the entry against its settings.",
  ],
  steps: [
    "To add Baoboo, run:\n  baoboo connect claude-desktop\nThen quit and reopen Claude Desktop and check for Baoboo's tools. If they're missing, run `baoboo connect claude-desktop --print` and check the entry against its settings.",
  ],
  tier: "pull",
  verification: "from-docs",
  nudge: {
    external: [
      {
        id: "claude-deeplink-prefill",
        level: "from-docs",
        note: "claude://?q=... pre-fills the composer, it does not send. Used only as the one-click action of an OS notification.",
      },
    ],
    scheduler: {
      level: "from-docs",
      minMinutes: 60,
      note: "Desktop scheduled tasks (Hourly... Custom cron); the app must be open and awake; forms enforce 1 hour, asking Claude in a session allows 1 minute. Created in the UI.",
    },
    mcpNotifications: "list_changed refreshes tools only; no MCP notification starts a turn.",
  },
};

export const claudeCode: AppPreset = {
  id: "claude-code",
  title: "Claude Code (terminal and desktop Code tab)",
  detect: { bins: ["claude"], apps: ["/Applications/Claude.app"] },
  config: {
    host: "claudeCode",
    format: "json",
    key: ["mcpServers"],
    stdio: (c) => ({ type: "stdio", ...std(c) }),
    remote: (c) => ({ type: "http", url: c.url, headers: { Authorization: `Bearer ${c.token}` } }),
    restart: false,
  },
  steps: [
    "After adding the entry to Claude Code's settings, open a new conversation and check for Baoboo's tools.",
    hasConfirmationWindow()
      ? "On a Mac, share the conversation and confirm in Baoboo to let friends ask."
      : ownUseOnlySentence(),
  ],
  tier: "headless-via-adapter",
  verification: "verified-local",
  nudge: {
    external: [
      {
        id: "claude-inbox-socket",
        level: "verified-local",
        note: "/tmp/cc-socks/<pid>.sock starts a turn in an open session (needs session binding).",
      },
      {
        id: "claude-channel",
        level: "verified-local",
        note: "Channels (baoboo claude): tier 1, already implemented.",
      },
    ],
    scheduler: {
      level: "from-docs",
      minMinutes: 1,
      note: "/loop (session-bound, 1 min) and Desktop scheduled tasks.",
    },
  },
};
