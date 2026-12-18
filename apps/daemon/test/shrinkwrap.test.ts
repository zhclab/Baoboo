// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error
import { shrinkwrapFromPnpm } from "../scripts/lib/shrinkwrap-from-pnpm.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const root = { name: "baoboo-cli", version: "9.9.9" };
const I = (n: string) => `sha512-${n}==`;

const LOCK = `---
lockfileVersion: '9.0'
importers:
  .: {}
---
lockfileVersion: '9.0'
importers:
  app:
    dependencies:
      a: {specifier: ^1, version: 1.0.0}
      b: {specifier: ^1, version: 1.0.0(p@1.0.0)}
packages:
  a@1.0.0: {resolution: {integrity: ${I("a")}}}
  b@1.0.0:
    resolution: {integrity: ${I("b")}}
    peerDependencies: {p: '*', sc: '*'}
    peerDependenciesMeta: {sc: {optional: true}}
  c@1.0.0: {resolution: {integrity: ${I("c1")}}}
  c@2.0.0: {resolution: {integrity: ${I("c2")}}}
  p@1.0.0: {resolution: {integrity: ${I("p")}}}
  sc@8.0.0: {resolution: {integrity: ${I("sc")}}}
  o@1.0.0: {resolution: {integrity: ${I("o")}}, os: [darwin], cpu: [arm64]}
snapshots:
  a@1.0.0:
    dependencies: {c: 1.0.0}
  b@1.0.0(p@1.0.0):
    dependencies: {c: 2.0.0, p: 1.0.0}
    optionalDependencies: {sc: 8.0.0, o: 1.0.0}
  c@1.0.0: {}
  c@2.0.0: {}
  p@1.0.0: {}
  sc@8.0.0: {}
  o@1.0.0: {}
`;

describe("npm-shrinkwrap.json from pnpm-lock.yaml", () => {
  it("flat where it can, nested where two versions meet; peers kept, optional peers left out; integrity from the lock", () => {
    const { shrinkwrap, versions } = shrinkwrapFromPnpm({
      lockText: LOCK,
      importer: "app",
      names: ["a", "b"],
      root,
    });
    expect(versions).toEqual({ a: "1.0.0", b: "1.0.0" });
    const p = shrinkwrap.packages;
    expect(Object.keys(p).sort()).toEqual([
      "",
      "node_modules/a",
      "node_modules/b",
      "node_modules/b/node_modules/c",
      "node_modules/c",
      "node_modules/o",
      "node_modules/p",
    ]);
    expect(p["node_modules/c"]).toMatchObject({ version: "1.0.0", integrity: I("c1") });
    expect(p["node_modules/b/node_modules/c"]).toMatchObject({
      version: "2.0.0",
      integrity: I("c2"),
    });
    expect(p["node_modules/b"]).toMatchObject({
      dependencies: { c: "2.0.0" },
      peerDependencies: { p: "1.0.0" },
      optionalDependencies: { o: "1.0.0" },
    });
    expect(p["node_modules/o"]).toMatchObject({ optional: true, os: ["darwin"], cpu: ["arm64"] });
    expect(p["node_modules/a"].resolved).toBe("https://registry.npmjs.org/a/-/a-1.0.0.tgz");
    expect(shrinkwrap).toMatchObject({ lockfileVersion: 3, requires: true, name: "baoboo-cli" });
  });

  it("refuses what it cannot pin: a missing importer, dependency or integrity", () => {
    const args = { lockText: LOCK, importer: "app", names: ["a"], root };
    expect(() => shrinkwrapFromPnpm({ ...args, importer: "nope" })).toThrow(/no importer/);
    expect(() => shrinkwrapFromPnpm({ ...args, names: ["zz"] })).toThrow(/no dependency zz/);
    expect(() =>
      shrinkwrapFromPnpm({
        ...args,
        lockText: LOCK.replace(`{resolution: {integrity: ${I("c1")}}}`, "{resolution: {}}"),
      }),
    ).toThrow(/no integrity for c@1.0.0/);
  });

  it("the real lock: every package of the CLI's tree at the version and integrity pnpm-lock.yaml pins", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, "apps/daemon/package.json"), "utf8"));
    const names = Object.keys(pkg.dependencies).filter(
      (n) => !n.startsWith("@baoboo/") && n !== "tsx",
    );
    const lockText = fs.readFileSync(path.join(repo, "pnpm-lock.yaml"), "utf8");
    const { shrinkwrap } = shrinkwrapFromPnpm({ lockText, importer: "apps/daemon", names, root });
    const entries = Object.entries(shrinkwrap.packages).filter(([k]) => k) as [
      string,
      { version: string; integrity: string },
    ][];
    expect(entries.length).toBeGreaterThan(50);
    for (const [loc, e] of entries) {
      const name = loc.slice(loc.lastIndexOf("node_modules/") + "node_modules/".length);
      const line = `${name.includes("/") ? `'${name}` : name}@${e.version}${name.includes("/") ? "'" : ""}:\n    resolution: {integrity: ${e.integrity}`;
      expect(lockText, `${name}@${e.version}`).toContain(line);
    }
  });

  it("pack-dist uses it, and no longer asks npm to resolve the tree", () => {
    const src = fs.readFileSync(path.join(repo, "apps/daemon/scripts/pack-dist.mjs"), "utf8");
    expect(src).toContain("shrinkwrapFromPnpm(");
    expect(src).not.toMatch(/--package-lock-only/);
    expect(src).toMatch(/"npm", \["ci", "--ignore-scripts"/);
    expect(src).toContain("m.bundleDependencies = [...external];");
  });
});
