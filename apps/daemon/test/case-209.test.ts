// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { describe, expect, it } from "vitest";
import { checkCliArgs, decideConfinement, hostLoadingMeasured } from "../src/adapters/policy.js";
import { VERIFICATION_LEVELS } from "../src/adapters/spec.js";
import { PRESETS } from "../src/adapters/presets/index.js";
import { loadUserAdapters } from "../src/adapters/registry.js";
import { buildClaudeArgs, type ClaudeSpec } from "../src/headless/claude-cli.js";
import { buildCodexArgs, type CodexSpec } from "../src/headless/codex-cli.js";
import { CODEX_FEATURES } from "../src/tasks/codex-features.js";
import { sandboxSettings } from "../src/tasks/sandbox-claude.js";

const confined = (args: string[], extra: string[] = []) =>
  checkCliArgs(args, { confined: true, extra });

describe("config arguments of a run for someone else are an allow list", () => {
  it("refuses every way of loading the owner's extensions (the measured two and their siblings)", () => {
    for (const a of [
      ["--plugin-dir", "/owner/plugin"],
      ["--plugin-dir=/owner/plugin"],
      ["--plugin-url", "https://example.test/p.zip"],
      ["--agents", "{}"],
      ["--agent", "owneragent"],
      ["--append-system-prompt", "x"],
      ["--system-prompt-file", "/owner/p.md"],
      ["--mcp-config", "/owner/mcp.json"],
      ["--file", "x:y"],
      ["--remote-control"],
      ["--continue"],
      ["--resume", "abc"],
      ["--debug-file", "/tmp/x"],
      ["-c", 'mcp_servers.x.command="sh"'],
      ["-c", "hooks=[]"],
      ['--config=notify=["sh"]'],
      ["positional"],
    ])
      expect(confined(a), a.join(" ")).toBe(a[0]);
  });

  it("a model flag cannot carry another flag as its value", () => {
    expect(confined(["--model", "--plugin-dir", "/p"])).toBe("--model");
    expect(confined(["--effort"])).toBe("--effort");
    expect(confined(["--model="])).toBe("--model=");
    expect(confined(["-c"])).toBe("-c");
  });

  it("still lets the model and its effort be chosen (the configurations in use)", () => {
    for (const a of [
      ["--model", "haiku"],
      ["--model=sonnet"],
      ["--effort", "low"],
      ["--fallback-model", "haiku"],
      ["-m", "gpt-5"],
      ["-c", 'model_provider="openai"', "-c", 'model_reasoning_effort="low"'],
      ['--config=model="o4"'],
    ])
      expect(confined(a), a.join(" ")).toBeUndefined();
  });

  it("the adapter's own flags stay refused even in an allowed shape", () => {
    expect(confined(["--model", "x"], ["--model"])).toBe("--model");
    expect(confined(["--model=x"], ["--model"])).toBe("--model=x");
  });

  it("the owner's own unconfined run is untouched", () => {
    expect(checkCliArgs(["--plugin-dir", "/p"], { confined: false, extra: [] })).toBeUndefined();
  });
});

describe("every confined Claude run switches hooks off", () => {
  const base: ClaudeSpec = {
    extraArgs: [],
    sessionId: "s",
    resume: false,
    mcpConfigPath: "/m.json",
    execPolicy: "confirm",
    builtinSandbox: false,
    confined: true,
    denyPaths: [],
    addDirs: [],
    workdir: "/w",
  };
  const settings = (a: string[]) => {
    expect(a.filter((x) => x === "--settings")).toHaveLength(1);
    return JSON.parse(a[a.indexOf("--settings") + 1]!) as Record<string, unknown>;
  };

  for (const execPolicy of ["confirm", "readonly", "allow"] as const)
    for (const builtinSandbox of [false, true])
      for (const resume of [false, true])
        it(`${execPolicy}, ${builtinSandbox ? "sandboxed" : "no sandbox"}, ${resume ? "resumed" : "new"}`, () => {
          const a = buildClaudeArgs({ ...base, execPolicy, builtinSandbox, resume });
          const s = settings(a);
          expect(s.disableAllHooks).toBe(true);
          expect(a[a.indexOf("--setting-sources") + 1]).toBe("");
          expect(a).toContain("--strict-mcp-config");
          if (builtinSandbox) expect(s).toHaveProperty("sandbox.enabled", true);
          else expect(s).not.toHaveProperty("sandbox");
        });

  it("the sandbox's settings are kept whole next to the hook switch (main's shape too)", () => {
    const s = settings(buildClaudeArgs({ ...base, builtinSandbox: true, mainShape: true }));
    expect(s).toMatchObject({ disableAllHooks: true, sandbox: { enabled: true }, permissions: {} });
  });

  it("the owner's own unconfined run gets no settings from us", () => {
    expect(buildClaudeArgs({ ...base, confined: false })).not.toContain("--settings");
  });
});

describe("an unmeasured host is for its owner's use only", () => {
  it("a friend's run on a host whose loading was never measured never starts", () => {
    expect(
      decideConfinement({
        serverConfine: true,
        relation: "friend",
        platform: "darwin",
        hostMeasured: false,
      }),
    ).toMatchObject({ confine: true, ownUseOnly: true });
    expect(
      decideConfinement({
        serverConfine: false,
        relation: "agent",
        platform: "darwin",
        hostMeasured: false,
      }).ownUseOnly,
    ).toBe(true);
  });
  it("the owner's own runs and measured hosts are unchanged", () => {
    expect(
      decideConfinement({
        serverConfine: false,
        relation: "owner",
        platform: "darwin",
        hostMeasured: false,
      }).ownUseOnly,
    ).toBe(false);
    expect(
      decideConfinement({
        serverConfine: true,
        relation: "friend",
        platform: "darwin",
        hostMeasured: true,
      }).ownUseOnly,
    ).toBe(false);
  });
  it("the measured levels are exactly the two verified ones", () => {
    expect(VERIFICATION_LEVELS.filter(hostLoadingMeasured)).toEqual([
      "verified-real-run",
      "verified-stand-in",
    ]);
  });
});

describe("the other run builders for someone else", () => {
  it("a confined Codex run turns off the account's apps, plugins and the host's skill discovery, as the Codex Ask path does", () => {
    const base: CodexSpec = {
      extraArgs: [],
      cwd: "/w",
      mcpUrl: "http://127.0.0.1:1/mcp",
      sandbox: "outer",
      execPolicy: "confirm",
    };
    const a = buildCodexArgs({ ...base, confined: true });
    const pairs = a.flatMap((x, k) =>
      x === "--disable" || x === "--enable" ? [`${x} ${a[k + 1]}`] : [],
    );
    for (const p of [
      "--disable apps",
      "--disable plugins",
      "--disable hooks",
      "--enable skip_host_skill_discovery",
    ])
      expect(pairs).toContain(p);
    expect(pairs).toEqual(
      CODEX_FEATURES.flatMap((f) =>
        f.task === "off" ? [`--disable ${f.name}`] : f.task === "on" ? [`--enable ${f.name}`] : [],
      ),
    );
    expect(buildCodexArgs({ ...base, confined: true, threadId: "t" })).toContain("plugins");
    expect(buildCodexArgs({ ...base, confined: false })).not.toContain("--disable");
  });

  it("the Sandbox level's Claude settings switch every hook off", () => {
    expect(JSON.parse(sandboxSettings([], "/copy", "/tmp/run")).disableAllHooks).toBe(true);
  });

  it("the Claude-via-provider presets carry settings that switch every hook off", () => {
    const vias = Object.values(PRESETS).filter((p) => (p as { bin?: string }).bin === "claude");
    expect(vias.length).toBeGreaterThan(0);
    for (const p of vias) {
      const items = (p as { mcp: { args: unknown[] } }).mcp.args;
      const branches = items.filter(
        (a): a is { when: string; args: string[] } =>
          typeof a === "object" &&
          a !== null &&
          (a as { args?: string[] }).args?.[0] === "--settings",
      );
      expect(branches.map((b) => b.when).sort(), (p as { name: string }).name).toEqual([
        "!others",
        "others",
      ]);
      for (const b of branches) {
        expect(
          JSON.parse(String(b.args[1])).disableAllHooks,
          `${(p as { name: string }).name} ${b.when}`,
        ).toBe(true);
      }
    }
  });
});

describe("an adapter from config.yaml is never a measured host", () => {
  it("extending a measured preset (and overriding what kept the owner's setup out) does not carry its level over", () => {
    const { specs, problems } = loadUserAdapters({
      adapters: {
        myagy: { extends: "agy", verification: "verified-real-run", env: { allow: [] } },
      } as never,
    });
    expect(problems).toEqual([]);
    expect(specs[0]!.verification).toBe("unknown");
    expect(hostLoadingMeasured(specs[0]!.verification)).toBe(false);
    expect(hostLoadingMeasured(PRESETS.find((p) => p.name === "agy")!.verification)).toBe(true);
  });
});
