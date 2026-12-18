// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import type { ArgItem, AdapterSpec } from "./spec.js";

export const PLACEHOLDERS = [
  "prompt",
  "prompt_file",
  "session_id",
  "workdir",
  "session_dir",
  "run_dir",
  "managed_home",
  "mcp_url",
  "mcp_token",
  "mcp_config",
  "model",
  "approve_tool",
  "item",
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

export interface TemplateVars {
  prompt?: string;
  prompt_file?: string;
  session_id?: string;
  workdir?: string;
  session_dir?: string;
  run_dir?: string;
  managed_home?: string;
  mcp_url?: string;
  mcp_token?: string;
  mcp_config?: string;
  model?: string;
  approve_tool?: string;
  item?: string;
  env?: NodeJS.ProcessEnv;
}

export interface Flags {
  first: boolean;
  resume: boolean;
  confined: boolean;
  policy: "allow" | "confirm" | "readonly";
  others?: boolean;
  model: boolean;
  mcp_config: boolean;
  add_dirs: string[];
}

const PH = /\{([a-z_]+)\}/g;
const ENV_PH = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function placeholdersIn(s: string): string[] {
  return [...s.matchAll(PH)].map((m) => m[1]!);
}

export function expand(s: string, vars: TemplateVars): string {
  s = s.replace(ENV_PH, (_m, name: string) => {
    const v = vars.env?.[name];
    if (v === undefined || v === "")
      throw new Error(
        `The environment variable ${name}, used in this app's adapter settings, is not set. Set it, then run this again.`,
      );
    return v;
  });
  return s.replace(PH, (_m, name: string) => {
    if (!(PLACEHOLDERS as readonly string[]).includes(name))
      throw new Error(`unknown placeholder {${name}}`);
    const v = vars[name as Placeholder];
    if (v === undefined) throw new Error(`placeholder {${name}} has no value here`);
    return v;
  });
}

export function testWhen(cond: string, f: Flags): boolean {
  const neg = cond.startsWith("!");
  const c = neg ? cond.slice(1) : cond;
  let r: boolean;
  if (c === "first") r = f.first;
  else if (c === "resume") r = f.resume;
  else if (c === "confined") r = f.confined;
  else if (c === "others") r = f.others === true;
  else if (c === "model") r = f.model;
  else if (c === "mcp_config") r = f.mcp_config;
  else if (c.startsWith("policy=")) r = f.policy === c.slice(7);
  else throw new Error(`unknown condition "${cond}"`);
  return neg ? !r : r;
}

export function expandArgs(items: ArgItem[], vars: TemplateVars, f: Flags): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (typeof it === "string") out.push(expand(it, vars));
    else if ("when" in it) {
      if (testWhen(it.when, f)) out.push(...it.args.map((a) => expand(a, vars)));
    } else {
      for (const d of f.add_dirs) out.push(...it.args.map((a) => expand(a, { ...vars, item: d })));
    }
  }
  return out;
}

export function expandDeep(v: unknown, vars: TemplateVars): unknown {
  if (typeof v === "string") return expand(v, vars);
  if (Array.isArray(v)) return v.map((x) => expandDeep(x, vars));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expandDeep(x, vars)]));
  return v;
}

function argStrings(items: ArgItem[]): string[] {
  return items.flatMap((it) => (typeof it === "string" ? [it] : it.args));
}
function deepStrings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(deepStrings);
  if (v && typeof v === "object") return Object.values(v).flatMap(deepStrings);
  return [];
}
function conds(items: ArgItem[]): string[] {
  return items.flatMap((it) => (typeof it !== "string" && "when" in it ? [it.when] : []));
}

export function validateSpecTemplates(s: AdapterSpec): string[] {
  const problems: string[] = [];
  const argLists: Array<[string, ArgItem[]]> = [
    ["base_args", s.base_args],
    ["first_args", s.first_args],
    ["resume_args", s.resume_args ?? []],
    ["tail_args", s.tail_args],
    ["mcp.args", s.mcp.args],
    ["policies.allow.args", s.policies.allow?.args ?? []],
    ["policies.readonly.args", s.policies.readonly?.args ?? []],
    ["policies.confirm.args", s.policies.confirm?.args ?? []],
    ["sandbox.own_args", s.sandbox.own_args],
  ];
  const strings: Array<[string, string[]]> = argLists.map(([n, l]) => [n, argStrings(l)]);
  strings.push(["mcp.env", Object.values(s.mcp.env)]);
  strings.push(["env.set", Object.values(s.env.set)]);
  for (const k of ["allow", "readonly", "confirm"] as const)
    strings.push([`policies.${k}.env`, Object.values(s.policies[k]?.env ?? {})]);
  strings.push(["state_dirs", s.state_dirs]);
  strings.push(["seed", s.seed.flatMap((x) => [x.from, x.to])]);
  if (s.mcp.file) strings.push(["mcp.file", [s.mcp.file.path, ...deepStrings(s.mcp.file.content)]]);
  for (const [where, list] of strings)
    for (const str of list)
      for (const p of placeholdersIn(str))
        if (!(PLACEHOLDERS as readonly string[]).includes(p))
          problems.push(`${where}: unknown placeholder {${p}}`);
  const probe: Flags = {
    first: true,
    resume: false,
    confined: true,
    policy: "allow",
    model: false,
    mcp_config: false,
    add_dirs: [],
  };
  for (const [where, l] of argLists)
    for (const c of conds(l))
      try {
        testWhen(c, probe);
      } catch {
        problems.push(`${where}: unknown condition "${c}"`);
      }
  const needsPrompt = s.prompt.delivery === "arg";
  const usesPrompt = strings.some(([, l]) => l.some((x) => placeholdersIn(x).includes("prompt")));
  if (needsPrompt && !usesPrompt) problems.push("prompt.delivery is arg but no argv uses {prompt}");
  if (!needsPrompt && usesPrompt) problems.push("{prompt} is used but prompt.delivery is not arg");
  const usesFile = strings.some(([, l]) =>
    l.some((x) => placeholdersIn(x).includes("prompt_file")),
  );
  if (s.prompt.delivery === "file" && !usesFile)
    problems.push("prompt.delivery is file but no argv uses {prompt_file}");
  if (s.session.mode === "client_generated" && s.transport === "cli") {
    const uses = [s.first_args, s.resume_args ?? []].some((l) =>
      argStrings(l).some((x) => placeholdersIn(x).includes("session_id")),
    );
    if (!uses)
      problems.push("client_generated sessions need {session_id} in first_args/resume_args");
  }
  return problems;
}
