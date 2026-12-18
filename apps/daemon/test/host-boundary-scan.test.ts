// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectEvery } from "./every.js";

const daemon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktopSidecar = path.resolve(daemon, "..", "desktop", "sidecar");
const THE_MODULE = [
  "core/host-paths.ts",
  "core/host-guard.ts",
  "core/host-spawn.ts",
  "core/host-config.ts",
  "core/scratch-host.ts",
];

const walk = (d: string): string[] =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? walk(path.join(d, e.name))
        : e.name.endsWith(".ts")
          ? [path.join(d, e.name)]
          : [],
    );

function code(text: string): string[] {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of text.split("\n")) {
    let line = raw;
    if (inBlock) {
      const i = line.indexOf("*/");
      if (i < 0) {
        out.push("");
        continue;
      }
      line = line.slice(i + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*.*?\*\//g, "");
    const b = line.indexOf("/*");
    if (b >= 0) {
      line = line.slice(0, b);
      inBlock = true;
    }
    line = line.replace(/(^|[^:"'`\\])\/\/.*$/, "$1");
    out.push(line);
  }
  return out;
}

const RULES: Array<[name: string, re: RegExp]> = [
  ["os.homedir / os.userInfo / os.tmpdir", /\bos\.(homedir|userInfo|tmpdir)\b/],
  [
    "homedir / userInfo / tmpdir imported by name",
    /\b(import|const)\b[^;]*\{[^}]*\b(homedir|userInfo|tmpdir)\b[^}]*\}[^;]*(node:os|"os")/,
  ],
  [
    "process.env.<home, PATH, temp or another tool's folder variable>",
    /\bprocess\.env\.(HOME|USERPROFILE|HOMEPATH|HOMEDRIVE|PATH|Path|TMPDIR|TEMP|TMP|XDG_[A-Z_]+|LOCALAPPDATA|APPDATA|CODEX_HOME|CLAUDE_CONFIG_DIR)\b/,
  ],
  [
    'process.env["HOME"] (bracket access)',
    /\bprocess\.env\[\s*["'`](HOME|USERPROFILE|HOMEPATH|HOMEDRIVE|PATH|Path|TMPDIR|TEMP|TMP|XDG_[A-Z_]+|LOCALAPPDATA|APPDATA|CODEX_HOME|CLAUDE_CONFIG_DIR)["'`]/,
  ],
  ['env["HOME"] (bracket access)', /\benv\[\s*["'`](HOME|USERPROFILE)["'`]/],
  [
    "destructuring the home, PATH or a folder variable out of process.env",
    /\{[^}]*\b(HOME|USERPROFILE|HOMEPATH|HOMEDRIVE|PATH|Path|TMPDIR|TEMP|TMP|XDG_[A-Z_]+|LOCALAPPDATA|APPDATA|CODEX_HOME|CLAUDE_CONFIG_DIR)\b[^}]*\}\s*=\s*process\.env\b/,
  ],
  ["a bare `~`", /["'`]~["'`]/],
  ["node:child_process outside core/host-spawn.ts", /["'`](node:)?child_process["'`]/],
  ["env.HOME / env.USERPROFILE", /\benv\.(HOME|USERPROFILE)\b/],
  ["a `~/` path template", /["'`]~[/\\]/],
  [
    "another tool's configuration or state folder",
    /["'`](\.claude\.json|\.claude|\.codex|\.gemini|\.cursor|\.qwen|\.zcode|\.kimi-code|\.cline|\.junie|\.lmstudio|\.warp|\.codebuddy|\.copilot|\.grok|\.hermes|\.openclaw|\.codeium|\.ssh|\.aws|\.gnupg|\.kube|\.docker)\b/,
  ],
  [
    "a per-user system folder (login items, application data, state)",
    /["'`/\\](LaunchAgents|Application Support|AppData|\.local\/state|\.local\/share|\.config\/systemd)\b|"Library"/,
  ],
  ["`.baoboo` under a home", /["'`](\.baoboo)["'`]/],
];

const ALLOW: Record<string, string[]> = {
  "session-bind/claude-host.ts": ['".claude"'],
  "session-bind/effects.ts": ['".claude"', '".claude/settings.local.json"'],
  "adapters/presets/gemini.ts": ["{workdir}/.gemini/settings.json"],
};

function scanFile(abs: string, rel: string): string[] {
  const hits: string[] = [];
  const lines = code(fs.readFileSync(abs, "utf8"));
  lines.forEach((line, i) => {
    for (const [name, re] of RULES) {
      if (!re.test(line)) continue;
      if ((ALLOW[rel] ?? []).some((a) => line.includes(a))) continue;
      hits.push(`${rel}:${i + 1}: ${name}: ${line.trim().slice(0, 110)}`);
    }
  });
  return hits;
}

describe("boundary ratchet", () => {
  const src = walk(path.join(daemon, "src")).map(
    (f) => [f, path.relative(path.join(daemon, "src"), f)] as const,
  );
  const sidecar = walk(desktopSidecar).map(
    (f) => [f, `sidecar/${path.relative(desktopSidecar, f)}`] as const,
  );

  it("sees the sources (guards against a scan that scans nothing)", () => {
    expect(src.length).toBeGreaterThan(100);
    expect(sidecar.length).toBeGreaterThanOrEqual(2);
    expectEvery(THE_MODULE, (m) => src.some(([, r]) => r === m), "modules seen in the scan");
  });

  it("no source file outside core/host-paths.ts and core/host-guard.ts reads the home, PATH, the temp folder or names another tool's files", () => {
    const hits = [...src, ...sidecar]
      .filter(([, rel]) => !THE_MODULE.includes(rel))
      .flatMap(([abs, rel]) => scanFile(abs, rel));
    expect(hits).toEqual([]);
  });

  it("the allow list only names files and lines that still exist (it may only shrink)", () => {
    for (const [rel, subs] of Object.entries(ALLOW)) {
      const text = fs.readFileSync(path.join(daemon, "src", rel), "utf8");
      for (const s of subs) expect(text, `${rel}: ${s}`).toContain(s);
    }
    expect(Object.keys(ALLOW).length).toBeLessThanOrEqual(3);
  });

  it("the scan itself catches what it is meant to catch", () => {
    const probe = (s: string): number =>
      code(s).filter((l) => RULES.some(([, re]) => re.test(l))).length;
    for (const bad of [
      "const h = os.homedir();",
      'import { homedir } from "node:os";',
      "const h = process.env.HOME;",
      'const p = path.join(home, ".codex", "config.toml");',
      'const f = "~/.claude.json";',
      "const f = `~/${x}`;",
      'path.join(home, "Library", "LaunchAgents")',
      "const a = env.HOME;",
    ])
      expect(probe(bad), bad).toBe(1);
    for (const ok of [
      "// os.homedir() in a comment",
      "/* process.env.HOME */",
      "const x = hostContext().home;",
    ])
      expect(probe(ok), ok).toBe(0);
  });
});
