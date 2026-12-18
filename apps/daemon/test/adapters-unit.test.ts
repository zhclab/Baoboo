// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildArgv } from "../src/adapters/argv.js";
import { extractValue, getPath, parseRun } from "../src/adapters/extract.js";
import { applySeed, attachMcp, detach, toToml } from "../src/adapters/mcp-attach.js";
import { adapterEnv, decideAdapterPolicy } from "../src/adapters/policy.js";
import { PRESETS, parseSpec } from "../src/adapters/presets/index.js";
import { BIND, bindFor } from "../src/adapters/presets/bind.js";
import { getAdapter, listAdapters, loadUserAdapters } from "../src/adapters/registry.js";
import { AdapterSpecSchema, type AdapterSpec } from "../src/adapters/spec.js";
import {
  expand,
  expandArgs,
  validateSpecTemplates,
  type Flags,
  type TemplateVars,
} from "../src/adapters/template.js";
import { ConfigSchema } from "../src/core/config.js";
import type { SandboxAvailability } from "../src/headless/sandbox.js";

const MAC: SandboxAvailability = { platform: "darwin", seatbelt: true, bwrap: false };
const LINUX: SandboxAvailability = { platform: "linux", seatbelt: false, bwrap: true };
const NONE: SandboxAvailability = { platform: "win32", seatbelt: false, bwrap: false };

const VARS: TemplateVars = {
  prompt: "PROMPT",
  prompt_file: "/work/.adapter-probe-input.md",
  session_id: "SID-1",
  workdir: "/work",
  session_dir: "/work/session",
  run_dir: "/run",
  managed_home: "/managed",
  mcp_url: "http://127.0.0.1:9/mcp",
  mcp_token: "TOKEN",
  mcp_config: "/run/mcp.json",
  model: "MODEL",
  approve_tool: "mcp__baoboo__approve",
  env: { SOME_KEY: "secret-value" },
};
const FLAGS: Flags = {
  first: true,
  resume: false,
  confined: true,
  policy: "allow",
  model: true,
  mcp_config: true,
  add_dirs: ["/work/session"],
};

describe("templating", () => {
  it("expands placeholders and fails loudly on unknown or valueless ones", () => {
    expect(expand("a {workdir} b {model}", VARS)).toBe("a /work b MODEL");
    expect(() => expand("{nope}", VARS)).toThrow(/unknown placeholder/);
    expect(() => expand("{session_id}", {})).toThrow(/no value/);
    expect(expand("{env:SOME_KEY}", VARS)).toBe("secret-value");
    expect(() => expand("{env:MISSING}", VARS)).toThrow(/MISSING.*is not set/);
  });
  it("conditional and repeated groups", () => {
    const items = [
      "x",
      { when: "model", args: ["-m", "{model}"] },
      { when: "!model", args: ["--nomodel"] },
      { when: "policy=readonly", args: ["--ro"] },
      { each: "add_dirs" as const, args: ["--add-dir", "{item}"] },
    ];
    expect(expandArgs(items, VARS, FLAGS)).toEqual([
      "x",
      "-m",
      "MODEL",
      "--add-dir",
      "/work/session",
    ]);
    expect(
      expandArgs(items, VARS, { ...FLAGS, model: false, policy: "readonly", add_dirs: [] }),
    ).toEqual(["x", "--nomodel", "--ro"]);
    expect(() => expandArgs([{ when: "bogus", args: [] }], VARS, FLAGS)).toThrow(
      /unknown condition/,
    );
  });
  it("validateSpecTemplates reports typos, prompt-delivery mismatches and missing session ids", () => {
    const base = { name: "t", bin: "t", mcp: { mode: "none" as const } };
    const bad = (extra: object): string[] =>
      validateSpecTemplates(AdapterSpecSchema.parse({ ...base, ...extra }));
    expect(bad({ first_args: ["{sesion_id}"] })[0]).toMatch(/unknown placeholder \{sesion_id\}/);
    expect(bad({ tail_args: ["{prompt}"], prompt: { delivery: "stdin" } })[0]).toMatch(
      /\{prompt\} is used/,
    );
    expect(bad({ prompt: { delivery: "arg" } })[0]).toMatch(/no argv uses \{prompt\}/);
    expect(bad({ prompt: { delivery: "file" } })[0]).toMatch(/\{prompt_file\}/);
    expect(bad({ session: { mode: "client_generated" }, first_args: ["--new"] })[0]).toMatch(
      /\{session_id\}/,
    );
    expect(bad({ first_args: [{ when: "wat", args: [] }] })[0]).toMatch(/unknown condition/);
    expect(bad({})).toEqual([]);
  });
  it("the schema rejects incoherent specs", () => {
    const base = { name: "t", bin: "t" };
    expect(() => AdapterSpecSchema.parse({ ...base, mcp: { mode: "flag" } })).toThrow();
    expect(() => AdapterSpecSchema.parse({ ...base, mcp: { mode: "env" } })).toThrow();
    expect(() => AdapterSpecSchema.parse({ ...base, mcp: { mode: "config_file" } })).toThrow();
    expect(() => AdapterSpecSchema.parse({ ...base, mcp: { mode: "acp" } })).toThrow(
      /transport acp/,
    );
    expect(() =>
      AdapterSpecSchema.parse({
        ...base,
        transport: "acp",
        acp_args: ["acp"],
        mcp: { mode: "none" },
        policies: { confirm: { via: "approve_tool" } },
      }),
    ).not.toThrow();
    expect(() =>
      AdapterSpecSchema.parse({
        ...base,
        mcp: { mode: "none" },
        policies: { confirm: { via: "acp_permission" } },
      }),
    ).toThrow(/needs transport acp/);
    expect(() =>
      AdapterSpecSchema.parse({ ...base, name: "Bad Name", mcp: { mode: "none" } }),
    ).toThrow();
  });
});

describe("extraction", () => {
  it("getPath handles dots, indexes and negative indexes", () => {
    const v = { a: { b: [{ c: 1 }, { c: 2 }] } };
    expect(getPath(v, "a.b[0].c")).toBe(1);
    expect(getPath(v, "a.b[-1].c")).toBe(2);
    expect(getPath(v, "a.x.c")).toBeUndefined();
  });
  const cap = (stdout: string, stderr = ""): { stdout: string; stderr: string } => ({
    stdout,
    stderr,
  });
  it("json, jsonl with match, regex, file, pick first/last/sum", () => {
    expect(
      extractValue(
        { kind: "json", path: "conversation_id", from: "stdout", group: 1, pick: "last" },
        cap('log line\n{"conversation_id":"c1"}\n'),
      ),
    ).toBe("c1");
    const jl =
      '{"type":"a","id":1}\nnot json\n{"type":"thread.started","thread_id":"T1"}\n{"type":"thread.started","thread_id":"T2"}\n';
    expect(
      extractValue(
        {
          kind: "jsonl",
          match: { type: "thread.started" },
          path: "thread_id",
          from: "stdout",
          group: 1,
          pick: "first",
        },
        cap(jl),
      ),
    ).toBe("T1");
    expect(
      extractValue(
        {
          kind: "jsonl",
          match: { type: "thread.started" },
          path: "thread_id",
          from: "stdout",
          group: 1,
          pick: "last",
        },
        cap(jl),
      ),
    ).toBe("T2");
    expect(
      extractValue(
        { kind: "regex", regex: "session: ([a-z0-9-]+)", from: "stderr", group: 1, pick: "last" },
        cap("", "x\nsession: abc-1\nsession: abc-2"),
      ),
    ).toBe("abc-2");
    const sum = '{"type":"s","n":3}\n{"type":"s","n":4}\n{"type":"o","n":100}\n';
    expect(
      extractValue(
        { kind: "jsonl", match: { type: "s" }, path: "n", from: "stdout", group: 1, pick: "sum" },
        cap(sum),
      ),
    ).toBe(7);
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ex-")), "id.txt");
    fs.writeFileSync(f, "id=Q9\n");
    expect(
      extractValue(
        { kind: "regex", regex: "id=(\\w+)", from: "file", file: "{x}", group: 1, pick: "last" },
        cap(""),
        { file: () => f },
      ),
    ).toBe("Q9");
    expect(
      extractValue(
        { kind: "json", path: "zzz", from: "stdout", group: 1, pick: "last" },
        cap("{}"),
      ),
    ).toBeUndefined();
  });
  it("parseRun: session id, usage, status and error message", () => {
    const spec = parseSpec({
      name: "x",
      bin: "x",
      mcp: { mode: "none" },
      output: {
        format: "json",
        session_id: { kind: "json", path: "id" },
        usage: {
          input_tokens: { kind: "json", path: "u.i" },
          output_tokens: { kind: "json", path: "u.o" },
        },
        status: { extract: { kind: "json", path: "status" }, ok: ["SUCCESS"] },
        error_message: { kind: "json", path: "msg" },
      },
    });
    expect(
      parseRun(spec.output, {
        stdout: '{"id":"s","u":{"i":10,"o":2},"status":"SUCCESS"}',
        stderr: "",
      }),
    ).toEqual({
      sessionId: "s",
      failed: false,
      error: undefined,
      usage: { input_tokens: 10, output_tokens: 2 },
    });
    const bad = parseRun(spec.output, {
      stdout: '{"id":"s","status":"ERROR","msg":"quota"}',
      stderr: "",
    });
    expect(bad).toMatchObject({ failed: true, error: "quota" });
    expect(parseRun(spec.output, { stdout: "garbage", stderr: "" })).toMatchObject({
      failed: false,
    });
  });
});

describe("MCP attachment modes", () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "att-"))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const spec = (mcp: object, extra: object = {}): AdapterSpec =>
    parseSpec({ name: "t", bin: "t", mcp, ...extra });
  const vars = (): TemplateVars => ({ ...VARS, run_dir: dir });

  it("none, acp and flag attach nothing themselves", () => {
    for (const m of [{ mode: "none" }, { mode: "flag", args: ["--mcp", "{mcp_url}"] }]) {
      const a = attachMcp(spec(m), vars());
      expect(a).toEqual({ env: {}, cleanup: [] });
    }
    expect(
      buildArgv(
        spec({ mode: "flag", args: ["--mcp", "{mcp_url}", "--tok={mcp_token}"] }),
        VARS,
        FLAGS,
        { policyArgs: [], sandboxArgs: [] },
      ),
    ).toEqual(["--mcp", "http://127.0.0.1:9/mcp", "--tok=TOKEN"]);
  });
  it("env mode sets variables", () => {
    const a = attachMcp(spec({ mode: "env", env: { T: "{mcp_token}", U: "{mcp_url}" } }), vars());
    expect(a.env).toEqual({ T: "TOKEN", U: "http://127.0.0.1:9/mcp" });
  });
  it("config_file writes json/yaml/toml with mode 0600, exposes {mcp_config} to env, and is removed", () => {
    const content = {
      servers: {
        baoboo: {
          url: "{mcp_url}",
          headers: { Authorization: "Bearer {mcp_token}" },
          n: 1,
          on: true,
        },
      },
    };
    for (const format of ["json", "yaml", "toml"] as const) {
      const file = path.join(dir, `c.${format}`);
      const a = attachMcp(
        spec({
          mode: "config_file",
          env: { CFG: "{mcp_config}" },
          file: { path: file, format, content },
        }),
        vars(),
      );
      expect(a.configPath).toBe(file);
      expect(a.env.CFG).toBe(file);
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      const text = fs.readFileSync(file, "utf8");
      expect(text).toContain("Bearer TOKEN");
      if (format === "json") expect(JSON.parse(text).servers.baoboo.n).toBe(1);
      if (format === "yaml") expect(YAML.parse(text).servers.baoboo.on).toBe(true);
      if (format === "toml") expect(text).toContain("[servers.baoboo.headers]");
      detach(a);
      expect(fs.existsSync(file)).toBe(false);
    }
  });
  it("refuses to overwrite a file the user already has", () => {
    const file = path.join(dir, "mine.json");
    fs.writeFileSync(file, "{}");
    expect(() =>
      attachMcp(spec({ mode: "config_file", file: { path: file, content: {} } }), vars()),
    ).toThrow(/a file is already there/);
    expect(fs.readFileSync(file, "utf8")).toBe("{}");
  });
  it("toToml nests tables and quotes keys", () => {
    expect(toToml({ top: 1, a: { "b.c": "x", d: { e: [1, 2] } } })).toBe(
      'top = 1\n\n[a]\n"b.c" = "x"\n\n[a.d]\ne = [1, 2]\n',
    );
  });
  it("seed links children except the excluded ones, and is idempotent", () => {
    const home = path.join(dir, "home");
    fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(path.join(home, ".gemini", "auth.json"), "{}");
    fs.writeFileSync(path.join(home, ".gemini", "settings.json"), "{}");
    fs.writeFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "{}");
    const s = spec(
      { mode: "none" },
      {
        seed: [
          {
            from: "~/.gemini",
            to: "{run_dir}/g",
            link_children: true,
            exclude: ["config", "settings.json"],
          },
        ],
      },
    );
    applySeed(s, vars(), home);
    applySeed(s, vars(), home);
    expect(fs.readdirSync(path.join(dir, "g")).sort()).toEqual(["auth.json"]);
    expect(fs.lstatSync(path.join(dir, "g", "auth.json")).isSymbolicLink()).toBe(true);
  });
});

describe("policy and sandbox decisions", () => {
  const s = (extra: object): AdapterSpec =>
    parseSpec({ name: "t", bin: "t", mcp: { mode: "none" }, ...extra });
  const full = s({
    policies: {
      allow: { args: ["--yes"] },
      readonly: { args: ["--plan"] },
      confirm: { via: "approve_tool", args: ["--ask"] },
    },
  });
  const noConfirm = s({ policies: { allow: { args: ["--yes"] }, readonly: { args: [] } } });
  const allowOnly = s({ policies: { allow: { args: ["--yes"] } } });

  it("owner-driven runs are unconfined and keep the requested policy", () => {
    expect(
      decideAdapterPolicy({ spec: full, confine: false, requested: "allow", avail: NONE }),
    ).toMatchObject({ sandbox: "none", effectiveExecPolicy: "allow", policyArgs: ["--yes"] });
  });
  it("confined runs use the outer sandbox where one exists", () => {
    expect(
      decideAdapterPolicy({ spec: full, confine: true, requested: "allow", avail: MAC }).sandbox,
    ).toBe("seatbelt");
    expect(
      decideAdapterPolicy({ spec: full, confine: true, requested: "allow", avail: LINUX }).sandbox,
    ).toBe("bwrap");
  });
  it("no sandbox: allow falls back to confirm when the CLI can ask, else to readonly, else is refused", () => {
    expect(
      decideAdapterPolicy({ spec: full, confine: true, requested: "allow", avail: NONE }),
    ).toMatchObject({
      effectiveExecPolicy: "confirm",
      confirmVia: "approve_tool",
      degraded: expect.stringMatching(/fell back to confirm/),
    });
    const r = decideAdapterPolicy({
      spec: noConfirm,
      confine: true,
      requested: "allow",
      avail: NONE,
    });
    expect(r.refuse).toMatch(/confirm_unsupported/);
    const native = s({ policies: { allow: { args: [] }, readonly: { args: ["--plan"] } } });
    expect(
      decideAdapterPolicy({ spec: native, confine: true, requested: "allow", avail: NONE }),
    ).toMatchObject({
      effectiveExecPolicy: "readonly",
      policyArgs: ["--plan"],
      degraded: expect.stringMatching(/read-only instead of confirm/),
    });
  });
  it("confirm without an approval hook is degraded to readonly (enforced) or refused, with a reason", () => {
    const d = decideAdapterPolicy({
      spec: noConfirm,
      confine: true,
      requested: "confirm",
      avail: MAC,
    });
    expect(d).toMatchObject({ effectiveExecPolicy: "readonly", sandbox: "seatbelt" });
    expect(d.degraded).toMatch(/cannot ask the owner/);
    const r = decideAdapterPolicy({
      spec: allowOnly,
      confine: true,
      requested: "confirm",
      avail: MAC,
    });
    expect(r.refuse).toMatch(/^confirm_unsupported: t cannot ask the owner/);
  });
  it("readonly: native flag, or the outer sandbox, else refused; allow missing degrades", () => {
    expect(
      decideAdapterPolicy({ spec: full, confine: true, requested: "readonly", avail: MAC })
        .policyArgs,
    ).toEqual(["--plan"]);
    expect(
      decideAdapterPolicy({ spec: noConfirm, confine: true, requested: "readonly", avail: MAC })
        .refuse,
    ).toBeUndefined();
    expect(
      decideAdapterPolicy({ spec: noConfirm, confine: false, requested: "readonly", avail: MAC })
        .refuse,
    ).toMatch(/readonly_unsupported/);
    expect(
      decideAdapterPolicy({
        spec: s({ policies: { readonly: { args: [] } } }),
        confine: true,
        requested: "allow",
        avail: MAC,
      }),
    ).toMatchObject({ effectiveExecPolicy: "readonly" });
    expect(
      decideAdapterPolicy({
        spec: s({ policies: { confirm: { via: "approve_tool" } } }),
        confine: true,
        requested: "allow",
        avail: MAC,
      }).refuse,
    ).toMatch(/policy_unsupported/);
  });
  it("own sandbox strategy and none", () => {
    const own = s({
      sandbox: { strategy: "own", own_args: ["--sandbox"] },
      policies: { allow: { args: [] } },
    });
    expect(
      decideAdapterPolicy({ spec: own, confine: true, requested: "allow", avail: NONE }),
    ).toMatchObject({ sandbox: "own", sandboxArgs: ["--sandbox"], effectiveExecPolicy: "allow" });
    const none = s({ sandbox: { strategy: "none" }, policies: { allow: { args: [] } } });
    expect(
      decideAdapterPolicy({ spec: none, confine: true, requested: "allow", avail: MAC }).refuse,
    ).toMatch(/confirm_unsupported/);
  });
  it("environment: confined runs get the basics and declared non-secret variables only; drop and set apply", () => {
    const sp = s({ env: { allow: ["^MY_"], drop: ["^MY_DROP$"], set: {} } });
    const base = {
      PATH: "/bin",
      HOME: "/h",
      OPENAI_API_KEY: "k",
      MY_KEY: "m",
      MY_URL: "u",
      MY_DROP: "d",
      LC_ALL: "C",
    };
    expect(adapterEnv(sp, base, true, { X: "1" })).toEqual({
      PATH: "/bin",
      HOME: "/h",
      LC_ALL: "C",
      MY_URL: "u",
      X: "1",
    });
    expect(adapterEnv(sp, base, false, {})).toEqual({
      PATH: "/bin",
      HOME: "/h",
      OPENAI_API_KEY: "k",
      MY_KEY: "m",
      MY_URL: "u",
      LC_ALL: "C",
    });
  });
});

describe("registry and user adapters", () => {
  it("lists every preset once, parsed and valid", () => {
    const names = PRESETS.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of [
      "agy",
      "opencode",
      "gemini",
      "hermes",
      "openclaw",
      "zcode",
      "qwen",
      "cursor",
      "grok",
      "kimi",
      "copilot",
      "claude-glm",
      "agy-acp",
      "opencode-acp",
      "gemini-acp",
    ])
      expect(names).toContain(n);
    for (const p of PRESETS) expect(validateSpecTemplates(p)).toEqual([]);
  });
  it("user adapters from config: plain, extends, reserved names, bad entries do not hide good ones", () => {
    const cfg = ConfigSchema.parse({
      adapters: {
        mytool: { bin: "mytool", mcp: { mode: "none" } },
        agy2: { extends: "agy", bin: "/opt/agy" },
        claude: { bin: "x", mcp: { mode: "none" } },
        broken: { bin: "x", mcp: { mode: "flag" } },
        ghost: { extends: "nope", bin: "x" },
      },
    });
    const { specs, problems } = loadUserAdapters(cfg);
    expect(specs.map((x) => x.name).sort()).toEqual(["agy2", "mytool"]);
    expect(specs.find((x) => x.name === "agy2")).toMatchObject({
      bin: "/opt/agy",
      transport: "cli",
      output: expect.objectContaining({ format: "json" }),
    });
    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(
      /"claude" is a built-in name, so your own adapter can't use it\. Rename it in config\.yaml/,
    );
    expect(problems.join("\n")).toMatch(/it builds on "nope", a name Baoboo doesn't recognise/);
    expect(problems).toContain('adapter "broken": mcp: mcp.mode flag needs args');
    expect(getAdapter("mytool", cfg)?.source).toBe("config");
    expect(getAdapter("agy", cfg)?.source).toBe("preset");
    expect(
      listAdapters(ConfigSchema.parse({ adapters: { agy: { extends: "agy", bin: "mine" } } })).find(
        (e) => e.spec.name === "agy",
      ),
    ).toMatchObject({ source: "config" });
  });
  it("session binding capabilities are declared for verified vs documented", () => {
    expect(BIND.claude).toMatchObject({
      inject_live: { mechanism: "claude-inbox-socket", level: "verified" },
      native_session_id_env: expect.arrayContaining(["CLAUDE_CODE_SESSION_ID"]),
    });
    expect(BIND.codex).toMatchObject({
      inject_live: { mechanism: "codex-queue", level: "verified" },
      native_session_id_env: ["CODEX_THREAD_ID"],
    });
    expect(BIND.opencode!.export_context).toMatchObject({
      argv: ["opencode", "export", "{session_id}"],
    });
    expect(bindFor("opencode-acp").inject_live?.mechanism).toBe("opencode-http");
    expect(bindFor("claude-glm").native_session_id_env).toContain("CLAUDE_CODE_SESSION_ID");
    const agy = PRESETS.find((p) => p.name === "agy")!;
    expect(agy.session_bind.resume_closed).toEqual({ supported: true, level: "verified" });
    expect(agy.session_bind.inject_live).toBeUndefined();
  });
});

describe("generated argv of every preset", () => {
  const decisions = [
    { label: "confined allow (macOS)", confine: true, policy: "allow" as const, avail: MAC },
    { label: "readonly (macOS)", confine: true, policy: "readonly" as const, avail: MAC },
  ];
  for (const p of PRESETS.filter((x) => x.transport === "cli")) {
    it(`${p.name}: first turn, resume, readonly`, () => {
      const out: Record<string, string[] | string> = {};
      for (const d of decisions) {
        const dec = decideAdapterPolicy({
          spec: p,
          confine: d.confine,
          requested: d.policy,
          avail: d.avail,
        });
        if (dec.refuse) {
          out[d.label] = `REFUSED: ${dec.refuse}`;
          continue;
        }
        const vars: TemplateVars = {
          ...VARS,
          env: { ZAI_API_KEY: "k", KIMI_API_KEY: "k", DEEPSEEK_API_KEY: "k" },
        };
        if (p.prompt.delivery !== "arg") delete vars.prompt;
        if (p.prompt.delivery !== "file") delete vars.prompt_file;
        out[`${d.label} first`] = buildArgv(
          p,
          vars,
          { ...FLAGS, policy: dec.effectiveExecPolicy },
          dec,
        );
        if (p.resume_args)
          out[`${d.label} resume`] = buildArgv(
            p,
            vars,
            { ...FLAGS, first: false, resume: true, policy: dec.effectiveExecPolicy },
            dec,
          );
      }
      const text = JSON.stringify(out);
      expect(text).not.toMatch(/\/Users\/|\/home\//);
      expect(out).toMatchSnapshot();
    });
  }
  it("acp presets start their server with the documented subcommand", () => {
    const acp = Object.fromEntries(
      PRESETS.filter((p) => p.transport === "acp").map((p) => [
        p.name,
        `${p.bin} ${p.acp_args.join(" ")}`,
      ]),
    );
    expect(acp).toMatchSnapshot();
  });
  it("claude on third-party endpoints sets the base URL and takes the key from the daemon's environment", () => {
    const g = PRESETS.find((p) => p.name === "claude-glm")!;
    expect(g.env.set.ANTHROPIC_BASE_URL).toBe("https://api.z.ai/api/anthropic");
    expect(expand(g.env.set.ANTHROPIC_AUTH_TOKEN!, { env: { ZAI_API_KEY: "kk" } })).toBe("kk");
    expect(() => expand(g.env.set.ANTHROPIC_AUTH_TOKEN!, { env: {} })).toThrow(
      /ZAI_API_KEY.*is not set/,
    );
    expect(g.env.drop).toContain("^ANTHROPIC_API_KEY$");
  });
});
