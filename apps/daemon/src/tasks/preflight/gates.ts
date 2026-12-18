// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { execFile } from "../../core/host-spawn.js";
import { isUnsafeWorkdir } from "../../session-bind/workdir.js";

export type LoginState = "ok" | "no_stored_login" | "env_credential" | "unknown";

export interface AuthStatus {
  loggedIn: boolean;
  authMethod?: string;
  apiKeySource?: string;
}

export function parseAuthStatus(stdout: string): AuthStatus | undefined {
  try {
    const j = JSON.parse(stdout.trim()) as Record<string, unknown>;
    if (typeof j.loggedIn !== "boolean") return undefined;
    return {
      loggedIn: j.loggedIn,
      ...(typeof j.authMethod === "string" ? { authMethod: j.authMethod } : {}),
      ...(typeof j.apiKeySource === "string" ? { apiKeySource: j.apiKeySource } : {}),
    };
  } catch {
    return undefined;
  }
}

export type AuthProbe = (env: NodeJS.ProcessEnv) => Promise<AuthStatus | undefined>;

export const claudeAuthProbe =
  (claudeBin: string, onAnswer?: (a: AuthAnswer) => void): AuthProbe =>
  (env) =>
    new Promise((resolve) => {
      const t0 = Date.now();
      execFile(claudeBin, ["auth", "status"], { env, timeout: 10_000 }, (err, stdout, stderr) => {
        const parsed = parseAuthStatus(String(stdout ?? ""));
        onAnswer?.({
          loggedIn: parsed?.loggedIn,
          authMethod: parsed?.authMethod,
          ms: Date.now() - t0,
          exit: (err as { code?: unknown } | null)?.code ?? 0,
          killed: !!(err as { killed?: boolean } | null)?.killed,
          stderr: String(stderr ?? "").slice(0, 160),
        });
        resolve(parsed);
      });
    });

export interface AuthAnswer {
  loggedIn: boolean | undefined;
  authMethod: string | undefined;
  ms: number;
  exit: unknown;
  killed: boolean;
  stderr: string;
}

export async function loginState(
  probe: AuthProbe,
  confined: NodeJS.ProcessEnv,
  full: NodeJS.ProcessEnv,
): Promise<LoginState> {
  const c = await probe(confined);
  if (!c) return "unknown";
  if (c.loggedIn) return "ok";
  const f = await probe(full);
  if (!f) return "unknown";
  if (f.loggedIn) return "env_credential";
  return "no_stored_login";
}

export function isGitProject(workdir: string): boolean {
  let d = path.resolve(workdir);
  for (;;) {
    try {
      if (fs.existsSync(path.join(d, ".git"))) return true;
    } catch {
      return false;
    }
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

export { isUnsafeWorkdir };
