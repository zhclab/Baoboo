// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import * as chat from "./chat-apps.js";
import { claudeCode, claudeDesktop } from "./claude.js";
import { antigravity, geminiCli, kimi, opencode, qwenCode, zcode } from "./cli-tools.js";
import { codexApp } from "./codex.js";
import { cline, cursor, junie, roo, trae, vscode, windsurf, zed } from "./editors.js";
import type { AppPreset } from "./types.js";

export const APPS: AppPreset[] = [
  claudeDesktop,
  claudeCode,
  codexApp,
  cursor,
  windsurf,
  vscode,
  zed,
  cline,
  roo,
  trae,
  junie,
  zcode,
  kimi,
  antigravity,
  geminiCli,
  opencode,
  qwenCode,
  chat.lmstudio,
  chat.warp,
  chat.codebuddy,
  chat.jan,
  chat.cherry,
  chat.chatgptDesktop,
  chat.doubao,
  chat.qwenChat,
  chat.deepseek,
  chat.zhipuChat,
  chat.msty,
  chat.chatbox,
  chat.raycast,
  chat.perplexity,
  chat.webChats,
];

export const getApp = (id: string): AppPreset | undefined => APPS.find((a) => a.id === id);
export type { AppPreset } from "./types.js";
