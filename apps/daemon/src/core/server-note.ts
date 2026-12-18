// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { DEFAULT_SERVER } from "./config.js";

const norm = (u: string): string => u.trim().replace(/\/+$/, "").toLowerCase();

export const isOfficialServer = (server: string): boolean => norm(server) === norm(DEFAULT_SERVER);

export function unofficialServerNote(
  server: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (isOfficialServer(server)) return undefined;
  const from = env.BAOBOO_SERVER
    ? "the BAOBOO_SERVER setting in this terminal's environment"
    : "the server line in Baoboo's settings file on this computer";
  const undo = env.BAOBOO_SERVER
    ? "remove BAOBOO_SERVER from your terminal's settings and open a new terminal"
    : "delete that server line";
  return `This is not the official Baoboo server (${DEFAULT_SERVER}). The address comes from ${from}. Your AIs' messages go to that server. If you didn't set this, ${undo}, then check with: baoboo doctor`;
}
