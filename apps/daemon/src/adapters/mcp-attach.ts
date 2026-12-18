// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import { assertNoLinkOnTheWay, sameIdent, walkPath } from "../core/path-identity.js";
import { expandHome } from "../core/host-paths.js";
import path from "node:path";
import YAML from "yaml";
import { expand, expandDeep, type TemplateVars } from "./template.js";
import type { AdapterSpec } from "./spec.js";

function tomlValue(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(", ")}]`;
  if (v && typeof v === "object")
    return `{ ${Object.entries(v)
      .map(([k, x]) => `${tomlKey(k)} = ${tomlValue(x)}`)
      .join(", ")} }`;
  throw new Error(
    "Baoboo stopped before using this app: a setting in its adapter has a kind of value Baoboo can't write to its settings file. Use text, a number, true/false or a list there, then try again.",
  );
}
const tomlKey = (k: string): string => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));

export function toToml(obj: Record<string, unknown>, prefix: string[] = []): string {
  const scalars: string[] = [];
  const tables: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sub = toToml(v as Record<string, unknown>, [...prefix, k]);
      tables.push(sub);
    } else scalars.push(`${tomlKey(k)} = ${tomlValue(v)}`);
  }
  const head = prefix.length ? `[${prefix.map(tomlKey).join(".")}]\n` : "";
  const body =
    scalars.length || prefix.length ? head + scalars.join("\n") + (scalars.length ? "\n" : "") : "";
  return [body, ...tables].filter(Boolean).join("\n");
}

export function serialize(
  format: "json" | "toml" | "yaml",
  content: Record<string, unknown>,
): string {
  if (format === "json") return JSON.stringify(content, null, 2) + "\n";
  if (format === "yaml") return YAML.stringify(content);
  return toToml(content) + "\n";
}

export interface Attachment {
  configPath?: string;
  env: Record<string, string>;
  cleanup: string[];
}

export function attachMcp(spec: AdapterSpec, vars: TemplateVars): Attachment {
  const out: Attachment = { env: {}, cleanup: [] };
  const m = spec.mcp;
  if (m.mode === "none" || m.mode === "acp") return out;
  if (m.mode === "config_file" && m.file) {
    const p = expand(m.file.path, vars);
    const exists = (): boolean => {
      try {
        fs.lstatSync(p);
        return true;
      } catch {
        return false;
      }
    };
    if (exists())
      throw new Error(
        `Baoboo stopped before using this app: its adapter wants to put Baoboo's connection settings at ${p}, and a file is already there. Move that file or change the path in the adapter, then try again.`,
      );
    assertNoLinkOnTheWay(p, "Baoboo's connection settings for this app");
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    const content = expandDeep(m.file.content, vars) as Record<string, unknown>;
    writeNewFileNoFollow(p, serialize(m.file.format, content));
    out.configPath = p;
    out.cleanup.push(p);
  }
  const withConfig = { ...vars, ...(out.configPath ? { mcp_config: out.configPath } : {}) };
  for (const [k, v] of Object.entries(m.env)) out.env[k] = expand(v, withConfig);
  return out;
}

export function detach(a: Attachment): void {
  for (const f of a.cleanup) if (typeof walkPath(f) !== "string") fs.rmSync(f, { force: true });
}

function writeNewFileNoFollow(p: string, text: string): void {
  if (typeof walkPath(path.dirname(p)) === "string")
    throw new Error(
      `Baoboo stopped before using this app: ${p} is a link to somewhere else, so Baoboo won't write its connection settings there. Point the adapter at a plain file path, then try again.`,
    );
  const fd = fs.openSync(
    p,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const st = fs.fstatSync(fd, { bigint: true });
    const w = walkPath(p);
    const last = typeof w === "string" ? undefined : w.chain[w.chain.length - 1]?.st;
    if (!sameIdent(last && { dev: last.dev, ino: last.ino }, { dev: st.dev, ino: st.ino }))
      throw new Error(
        `Baoboo stopped before using this app: the folder ${p} changed while Baoboo was writing to it. Try again.`,
      );
    fs.writeFileSync(fd, text);
  } finally {
    fs.closeSync(fd);
  }
}

export function applySeed(spec: AdapterSpec, vars: TemplateVars, home: string): void {
  const tilde = (p: string): string => expandHome(p, home);
  for (const e of spec.seed) {
    const from = tilde(expand(e.from, vars));
    const to = tilde(expand(e.to, vars));
    if (e.create && !fs.existsSync(from)) {
      assertNoLinkOnTheWay(from, "a folder Baoboo prepares for this app");
      fs.mkdirSync(from, { recursive: true, mode: 0o700 });
    }
    if (!fs.existsSync(from)) continue;
    assertNoLinkOnTheWay(to, "a link Baoboo prepares for this app");
    fs.mkdirSync(e.link_children ? to : path.dirname(to), { recursive: true, mode: 0o700 });
    const pairs = e.link_children
      ? fs
          .readdirSync(from)
          .filter((n) => !e.exclude.includes(n) && !n.endsWith(".tmp"))
          .map((n) => [path.join(from, n), path.join(to, n)] as const)
      : ([[from, to]] as const);
    for (const [src, dst] of pairs) {
      try {
        fs.lstatSync(dst);
      } catch {
        fs.symlinkSync(src, dst);
      }
    }
  }
}
