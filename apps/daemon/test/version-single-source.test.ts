// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLIENT_VERSION } from "../src/core/agent-context.js";
import { treeOf, versionInfo } from "../src/version.js";
import { withoutSchemaMap } from "./version-schema-map.js";
import { versionReport } from "../src/version-report.js";
// @ts-expect-error
import { buildVersion } from "../scripts/lib/build-version.mjs";

const daemon = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(daemon, "../..");
const pkgVersion = JSON.parse(fs.readFileSync(path.join(daemon, "package.json"), "utf8")).version;

const OTHER_PROGRAMS: Record<string, string[]> = {
  "apps/daemon/src/commands/doctor.ts": ["0.160.0", "0.167.1"],
  "apps/daemon/src/session-bind/codex-host.ts": ["0.160.0", "0.167.1"],
  "apps/daemon/src/session-bind/codex-turns.ts": ["0.167.1", "0.169.0"],
  "apps/daemon/src/tasks/codex-features.ts": ["0.167.1"],
  "apps/daemon/src/session-bind/claude-host.ts": ["2.1.307", "2.1.322", "2.1.224"],
  "apps/daemon/src/session-bind/host-rules.ts": [
    "2.1.325",
    "2.1.330",
    "2.1.336",
    "2.1.337",
    "2.1.339",
    "2.1.340",
    "2.1.341",
    "2.1.345",
    "2.1.346",
    "2.1.347",
    "2.1.352",
    "2.1.353",
    "2.1.354",
    "2.1.355",
    "2.1.356",
    "2.1.357",
    "2.1.358",
  ],
  "apps/daemon/src/session-bind/conformance.ts": ["2.1.325"],
  "apps/daemon/src/mcp/channel-measured.ts": ["2.1.325"],
  "apps/daemon/src/tasks/agy-task.ts": ["1.5.10"],
  "apps/daemon/src/tasks/hermes-task.ts": ["0.20.2"],
  "apps/daemon/src/tasks/fork-point.ts": [
    "2.1.325",
    "2.1.330",
    "2.1.354",
    "2.1.357",
    "2.1.358",
    "0.167.1",
  ],
};

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.[cm]?tsx?$/.test(f))
    .map((f) => path.join(dir, f));
}

function literals(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  return [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );
}

const VERSION_LIKE = /^v?\d+\.\d+\.\d+$|baoboo[\w-]*\/\d+\.\d+\.\d+/;

describe("one version source", () => {
  it("no literal version string in apps/daemon/src or apps/desktop/sidecar, apart from other programs' measured versions", () => {
    const found: string[] = [];
    for (const dir of [path.join(daemon, "src"), path.join(repo, "apps/desktop/sidecar")])
      for (const f of sourceFiles(dir)) {
        const rel = path.relative(repo, f);
        for (const l of literals(withoutSchemaMap(rel, fs.readFileSync(f, "utf8"))))
          if (VERSION_LIKE.test(l) && !(OTHER_PROGRAMS[rel] ?? []).includes(l))
            found.push(`${rel}: "${l}"`);
      }
    expect(found).toEqual([]);
  });

  it("the scanner itself finds what it must (a hello literal, a client name) and ignores comments", () => {
    expect(literals('const v = "0.2.10"; // "9.9.9"').filter((l) => VERSION_LIKE.test(l))).toEqual([
      "0.2.10",
    ]);
    expect(
      literals("const n = `baoboo-daemon/0.0.0`;").filter((l) => VERSION_LIKE.test(l)),
    ).toHaveLength(1);
    expect(
      literals('/* "1.2.3" */ const x = "2.1.x";').filter((l) => VERSION_LIKE.test(l)),
    ).toEqual([]);
  });

  it("hello, pairing, the in-session tool process and --version --json all say the package version", () => {
    expect(CLIENT_VERSION).toBe(pkgVersion);
    expect(versionInfo().version).toBe(pkgVersion);
    expect(versionReport().version).toBe(pkgVersion);
    for (const f of [
      "src/commands/pair.ts",
      "src/commands/mcp.ts",
      "src/commands/run.ts",
      "src/commands/run-modes.ts",
    ])
      expect(fs.readFileSync(path.join(daemon, f), "utf8")).toContain("CLIENT_VERSION");
    expect(fs.readFileSync(path.join(daemon, "src/core/agent-context.ts"), "utf8")).toMatch(
      /export const CLIENT_VERSION = versionInfo\(\)\.version;/,
    );
  });

  it("the report says whether the tree was clean, dirty or unknown", () => {
    expect(treeOf("0123456789")).toBe("clean");
    expect(treeOf("0123456789+dirty")).toBe("dirty");
    expect(treeOf("unknown")).toBe("unknown");
    expect(treeOf("source")).toBe("unknown");
    expect(versionReport().tree).toBe("unknown");
  });
});

describe("build-version.mjs: what a build bakes in", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" });
  const fake = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "version-bv-"));
    fs.mkdirSync(path.join(d, "apps/daemon"), { recursive: true });
    fs.writeFileSync(
      path.join(d, "apps/daemon/package.json"),
      JSON.stringify({ version: "9.8.7" }),
    );
    return d;
  };
  it("the package version and the commit; a change under the given paths marks it dirty", () => {
    const d = fake();
    git(d, "init", "-q");
    git(d, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A");
    git(d, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x");
    const v = buildVersion({ repo: d, paths: ["apps/daemon"] });
    expect(v.version).toBe("9.8.7");
    expect(v.commit).toMatch(/^[0-9a-f]{10}$/);
    fs.writeFileSync(path.join(d, "apps/daemon/x.ts"), "");
    expect(buildVersion({ repo: d, paths: ["apps/daemon"] }).commit).toBe(`${v.commit}+dirty`);
    fs.rmSync(d, { recursive: true, force: true });
  });
  it("without git the commit is unknown", () => {
    const d = fake();
    expect(buildVersion({ repo: d, paths: ["apps/daemon"] })).toEqual({
      version: "9.8.7",
      commit: "unknown",
    });
    fs.rmSync(d, { recursive: true, force: true });
  });
});

describe("the release -> data format map is the only release-number literal allowed (and only in its own shape)", () => {
  const map =
    'export const RELEASED_DATA_SCHEMAS: readonly { release: string; version: number }[] = [\n  { release: "0.3.0", version: 2 },\n];\n';
  it("is removed from data-version.ts alone", () => {
    expect(literals(withoutSchemaMap("apps/daemon/src/core/migrate/data-version.ts", map))).toEqual(
      [],
    );
    expect(literals(withoutSchemaMap("apps/daemon/src/other.ts", map))).toContain("0.3.0");
  });
  it("a version literal beside the map, or a map entry of another shape, is still a finding", () => {
    const f = "apps/daemon/src/core/migrate/data-version.ts";
    expect(literals(withoutSchemaMap(f, map + 'export const V = "0.3.1";'))).toContain("0.3.1");
    const odd = map.replace("version: 2", 'version: 2, note: "0.3.9"');
    expect(literals(withoutSchemaMap(f, odd))).toContain("0.3.0");
  });
  it("control: a version-like literal elsewhere in the declaration, or a lookalike path, stays a finding", () => {
    const f = "apps/daemon/src/core/migrate/data-version.ts";
    const inType = map.replace("version: number }[]", 'version: number; note: "0.3.7" }[]');
    expect(literals(withoutSchemaMap(f, inType))).toContain("0.3.7");
    const early = map.replace("release: string", 'release: "0.3.8"');
    expect(literals(withoutSchemaMap(f, early))).toContain("0.3.8");
    for (const rel of [
      "apps/daemon/src/evil/src/core/migrate/data-version.ts",
      "x/src/core/migrate/data-version.ts",
      "apps/daemon/src/core/migrate/data-version.ts.bak",
    ])
      expect(literals(withoutSchemaMap(rel, map))).toContain("0.3.0");
  });
});
