// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveExecutable } from "../core/host-paths.js";
import { resolveClaudeProgram } from "../commands/claude-bin.js";
import {
  claudeConfigDir,
  claudeStateFile,
  codexHomeDir,
  locateHostConfig,
} from "../core/host-config.js";

const readText = (f: string): string | undefined => {
  try {
    return fs.readFileSync(f, "utf8");
  } catch {
    return undefined;
  }
};
const readJson = (f: string): Record<string, unknown> | undefined => {
  const t = readText(f);
  if (t === undefined) return undefined;
  try {
    const j: unknown = JSON.parse(t);
    return j && typeof j === "object" && !Array.isArray(j)
      ? (j as Record<string, unknown>)
      : undefined;
  } catch {
    return { unparsable: t.length };
  }
};
const programFacts = (bin: string | undefined): string => {
  if (!bin) return "-";
  try {
    const real = fs.realpathSync(bin);
    const st = fs.statSync(real);
    return `${real}:${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return `${bin}:-`;
  }
};
const hash = (parts: unknown): string =>
  crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

export function codexIdentity(authFile: string): unknown {
  const a = readJson(authFile);
  if (!a) return "-";
  const tokens = (a.tokens ?? {}) as Record<string, unknown>;
  return {
    mode: a.auth_mode ?? null,
    account: tokens.account_id ?? null,
    apiKey: typeof a.OPENAI_API_KEY === "string" && a.OPENAI_API_KEY.length > 0,
    unparsable: a.unparsable ?? null,
  };
}

export function claudeIdentity(claudeJson: string): unknown {
  const j = readJson(claudeJson);
  if (!j) return "-";
  const o = (j.oauthAccount ?? {}) as Record<string, unknown>;
  return {
    account: o.accountUuid ?? null,
    org: o.organizationUuid ?? null,
    unparsable: j.unparsable ?? null,
  };
}

export interface RunSettings {
  model?: string | undefined;
  cli_args?: readonly string[] | undefined;
  bin?: string | undefined;
}

export function codexFingerprint(o: {
  env: NodeJS.ProcessEnv;
  home: string;
  run: RunSettings;
}): string {
  const user = codexHomeDir(o.env, o.home);
  return hash({
    who: codexIdentity(path.join(user, "auth.json")),
    config: readText(locateHostConfig("codex", { env: o.env, home: o.home }).file) ?? "-",
    run: { model: o.run.model ?? null, args: o.run.cli_args ?? [] },
    program: programFacts(o.run.bin),
  });
}

export function claudeFingerprint(o: {
  env: NodeJS.ProcessEnv;
  home: string;
  run: RunSettings;
}): string {
  const cfg = claudeConfigDir(o.env, o.home);
  return hash({
    who: claudeIdentity(claudeStateFile(o.env, o.home)),
    credentials: fs.existsSync(path.join(cfg, ".credentials.json")),
    settings: readText(path.join(cfg, "settings.json")) ?? "-",
    run: { model: o.run.model ?? null, args: o.run.cli_args ?? [] },
    program: programFacts(o.run.bin),
  });
}

export function adapterFingerprint(o: { run: RunSettings }): string {
  return hash({
    run: { model: o.run.model ?? null, args: o.run.cli_args ?? [] },
    program: programFacts(o.run.bin),
  });
}

export function fingerprintForHost(o: {
  host: string;
  env: NodeJS.ProcessEnv;
  home: string;
  agent: {
    model?: string | undefined;
    cli_args?: readonly string[] | undefined;
    cli_bin?: string | undefined;
  };
  bin?: string | undefined;
}): string {
  const run = (fallback: string): RunSettings => ({
    model: o.agent.model,
    cli_args: o.agent.cli_args,
    bin:
      o.bin ??
      (o.host === "claude-code"
        ? resolveClaudeProgram(o.agent.cli_bin ?? fallback, o.env)
        : resolveExecutable(o.agent.cli_bin ?? fallback, o.env)),
  });
  if (o.host === "codex")
    return codexFingerprint({
      env: o.env,
      home: o.home,
      run: run(o.env.BAOBOO_CODEX_BIN ?? "codex"),
    });
  if (o.host === "claude-code")
    return claudeFingerprint({
      env: o.env,
      home: o.home,
      run: run(o.env.BAOBOO_CLAUDE_BIN ?? "claude"),
    });
  return adapterFingerprint({
    run: run(o.env[`BAOBOO_${o.host.toUpperCase().replace(/-/g, "_")}_BIN`] ?? o.host),
  });
}
