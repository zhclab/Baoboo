// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { askBoundaryRules, askForkRules } from "../src/tasks/ask-claude.js";
import { hardLinkDenies } from "../src/tasks/hard-links.js";

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function project(files: Record<string, string>, links: Record<string, string> = {}): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "linked-attachment-")));
  roots.push(root);
  const p = path.join(root, "proj");
  fs.mkdirSync(p, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    if (body === "/") fs.mkdirSync(path.join(p, rel), { recursive: true });
    else {
      fs.mkdirSync(path.dirname(path.join(p, rel)), { recursive: true });
      fs.writeFileSync(path.join(p, rel), body);
    }
  }
  for (const [name, target] of Object.entries(links)) {
    fs.mkdirSync(path.dirname(path.join(p, name)), { recursive: true });
    fs.symlinkSync(target, path.join(p, name));
  }
  return p;
}
const names = (p: string, v: string[]) => v.map((x) => path.relative(p, x));
const rules = (p: string) =>
  askForkRules({ home: "/nohome", project: p, dataDir: "/nodata", agentDir: "/noagent" });

describe("links to secret files", () => {
  it("notes.txt -> .env is denied under its own name", () => {
    const p = project({ ".env": "K=1", "README.md": "hi" }, { "notes.txt": ".env" });
    const v = hardLinkDenies(p);
    expect(v.ok && names(p, v.deny)).toEqual(["notes.txt"]);
    expect(rules(p)).toContain("Read(./notes.txt)");
  });
  it("a link to .git/config, and one through a chain, are denied (each link by its final target)", () => {
    const p = project({ ".git/config": "x" }, { x: ".git/config", a: "b", b: "x" });
    const v = hardLinkDenies(p);
    expect(v.ok && names(p, v.deny)).toEqual(["a", "b", "x"]);
  });
  it("an absolute link and a link in a subfolder to a credentials file are denied", () => {
    const p = project({ "config/credentials/production.yml.enc": "e", "token.json": "{}" });
    fs.mkdirSync(path.join(p, "sub"));
    fs.symlinkSync(path.join(p, "token.json"), path.join(p, "sub/t.txt"));
    fs.symlinkSync("../config/credentials/production.yml.enc", path.join(p, "sub/c.txt"));
    const v = hardLinkDenies(p);
    expect(v.ok && names(p, v.deny)).toEqual(["sub/c.txt", "sub/t.txt"]);
  });
  it("a link to an ordinary file stays readable", () => {
    const p = project({ "src/a.ts": "a" }, { "b.ts": "src/a.ts" });
    expect(hardLinkDenies(p)).toEqual({ ok: true, deny: [], denyDirs: [] });
  });
  it("a dangling link, a loop and a link out of the project are not an error and not denied", () => {
    const out = project({ ".env": "K=1" });
    const p = project({}, { gone: "nowhere", loop: "loop", away: path.join(out, ".env") });
    expect(hardLinkDenies(p)).toEqual({ ok: true, deny: [], denyDirs: [] });
  });
  it("the project itself under a symlinked folder is judged by real paths", () => {
    const p = project({ ".env": "K=1" }, { "n.txt": ".env" });
    const alias = path.join(path.dirname(p), "alias");
    fs.symlinkSync(p, alias);
    const v = hardLinkDenies(alias);
    expect(v.ok && names(alias, v.deny)).toEqual(["n.txt"]);
  });
  it("a name a rule cannot carry holds Ask (fail closed), as for hard links", () => {
    const p = project({ ".env": "K=1" }, { "a[1].txt": ".env" });
    expect(() =>
      askBoundaryRules({
        home: "/h",
        project: p,
        dataDir: "/d",
        agentDir: "/a",
        list: (d) => fs.readdirSync(d),
      }),
    ).toThrow(/cannot deny/);
  });
});

describe("links to folders that hold a rule", () => {
  it.each([
    [".git", { ".git/config": "x" }],
    ["config/credentials", { "config/credentials/p.yml.enc": "x" }],
    [".m2", { ".m2/settings.xml": "x" }],
    ["config", { "config/credentials.yml": "x" }],
    [".git/logs", { ".git/logs/HEAD": "x" }],
  ] as const)("a link to %s is denied whole", (target, files) => {
    const p = project({ ...files }, { cfg: target });
    const v = hardLinkDenies(p);
    expect(v.ok && names(p, v.denyDirs)).toEqual(["cfg"]);
    const r = rules(p);
    expect(r).toContain("Read(./cfg)");
    expect(r).toContain("Read(./cfg/**)");
    const b = askBoundaryRules({
      home: "/h",
      project: p,
      dataDir: "/d",
      agentDir: "/a",
      list: (d) => fs.readdirSync(d),
    });
    expect(b).toContain(`Read(${path.join(p, "cfg")}/**)`.replace("Read(/", "Read(//"));
  });
  it("a link to src or to the project root is not denied", () => {
    const p = project({ "src/a.ts": "a" }, { s: "src", self: "." });
    expect(hardLinkDenies(p)).toEqual({ ok: true, deny: [], denyDirs: [] });
  });
});
