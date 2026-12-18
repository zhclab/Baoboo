// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";

export interface Logger {
  info(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  error(msg: string, extra?: Record<string, unknown>): void;
  debug(msg: string, extra?: Record<string, unknown>): void;
}

const SECRET_KEYS = /token|signature|private|secret|authorization|nonce|password|cookie|api_?key/i;
const CONTENT_KEYS =
  /^(text|body|content|prompt|message_text|stderr|stdout|tail|output|transcript|reply)$/i;
const MAX_DEPTH = 6;

export function redactForLog(v: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => redactForLog(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (SECRET_KEYS.test(k)) out[k] = "[redacted]";
    else if (CONTENT_KEYS.test(k))
      out[k] = typeof x === "string" ? `[${x.length} chars, not logged]` : "[not logged]";
    else out[k] = redactForLog(x, depth + 1);
  }
  return out;
}

function redact(extra: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  return redactForLog(extra) as Record<string, unknown>;
}

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
function rotateIfLarge(file: string, maxBytes: number): void {
  try {
    if (fs.statSync(file).size < maxBytes) return;
    fs.renameSync(file, `${file}.1`);
  } catch {
  }
}

export function fileLogger(
  file: string,
  opts: { stderr?: boolean; name?: string; maxBytes?: number } = {},
): Logger {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const maxBytes = opts.maxBytes ?? LOG_MAX_BYTES;
  let writes = 0;
  const write = (level: string, msg: string, extra?: Record<string, unknown>): void => {
    const line =
      JSON.stringify({
        t: new Date().toISOString(),
        level,
        name: opts.name,
        msg,
        ...redact(extra),
      }) + "\n";
    try {
      if (writes++ % 200 === 0) rotateIfLarge(file, maxBytes);
      fs.appendFileSync(file, line, { mode: 0o600 });
    } catch {
    }
    if (opts.stderr) process.stderr.write(line);
  };
  return {
    info: (m, e) => write("info", m, e),
    warn: (m, e) => write("warn", m, e),
    error: (m, e) => write("error", m, e),
    debug: (m, e) => write("debug", m, e),
  };
}

export const nullLogger: Logger = { info() {}, warn() {}, error() {}, debug() {} };
