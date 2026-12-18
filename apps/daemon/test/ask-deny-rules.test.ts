// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readBoundary } from "../src/adapters/policy.js";
import {
  AskBoundaryRefused,
  ASK_HOLD_REASONS,
  askBoundaryRules,
  askHoldFor,
  ruleSafePath,
} from "../src/tasks/ask-claude.js";
import { LEVEL_UNSUPPORTED_REASONS } from "@baoboo/protocol";

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-scratch-rev-")));
const locked: string[] = [];
afterAll(() => {
  for (const d of locked) fs.chmodSync(d, 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
});
const dirs = (home: string) => ({
  dataDir: path.join(home, ".baoboo"),
  agentDir: path.join(home, ".baoboo", "agents", "ai"),
});
const refusal = (f: () => unknown): string | undefined => {
  try {
    f();
    return undefined;
  } catch (e) {
    return e instanceof AskBoundaryRefused ? e.code : `other: ${String(e)}`;
  }
};

describe("a name a deny rule cannot carry means no fork (fail closed)", () => {
  it("a proof: a hard link `hl[1].txt` in the project to an outside file", () => {
    const home = path.join(tmp, "h1");
    const project = path.join(home, "code", "p");
    fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(home, ".ssh", "k.txt"), "secret\n");
    fs.linkSync(path.join(home, ".ssh", "k.txt"), path.join(project, "hl[1].txt"));
    const run = () =>
      askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) });
    expect(refusal(run)).toBe("name_not_supported");
    expect(askHoldFor({ home, project, ...dirs(home) })?.code).toBe("name_not_supported");
  }, 120_000);
  it("a proof: a sibling folder `sib[1]` beside the project (and `\\`, `*`, `?`, `{`, `(`)", () => {
    for (const name of ["sib[1]", "a\\b", "st*r", "q?", "br{x}", "pa(r)"]) {
      const home = path.join(tmp, `h2-${Buffer.from(name).toString("hex")}`);
      const project = path.join(home, "code", "p");
      fs.mkdirSync(project, { recursive: true });
      fs.mkdirSync(path.join(home, "code", name));
      expect(
        refusal(() =>
          askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) }),
        ),
        name,
      ).toBe("name_not_supported");
    }
  });
  it("ordinary names, spaces and dots included, still build the rules", () => {
    const home = path.join(tmp, "h3");
    const project = path.join(home, "My Code", "p.v2");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(home, "My Code", "other repo"));
    expect(
      askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) }),
    ).toContain(`Read(/${path.join(home, "My Code", "other repo")})`);
  });
});

describe("an entry that leads back to the project or above is never denied", () => {
  it("`/Volumes/Macintosh HD` -> `/`: a bisected rule is gone; the other volumes stay denied", () => {
    const tree: Record<string, string[]> = {
      "/Volumes": ["Macintosh HD", "Ext", "Other"],
      "/Volumes/Ext": ["proj", "sib"],
    };
    const b = readBoundary({
      owned: [],
      home: "/Users/me",
      runFolders: ["/Volumes/Ext/proj"],
      list: (d) => tree[d] ?? [],
      real: (p) => (p === "/Volumes/Macintosh HD" ? "/" : p),
    });
    expect(b.deny).not.toContain("/Volumes/Macintosh HD");
    expect(b.deny).toEqual(
      expect.arrayContaining(["/Volumes/Other", "/Volumes/Ext/sib", "/Users/me"]),
    );
  });
});

describe("a folder inside the project that cannot be read", () => {
  it("the level check says so (project_not_readable), the same as the run, never 'supported'", () => {
    if (process.getuid?.() === 0)
      throw new Error("this test needs a normal user: as root a locked folder is still readable");
    const home = path.join(tmp, "h5");
    const project = path.join(home, "code", "p");
    fs.mkdirSync(path.join(project, "shut"), { recursive: true });
    fs.chmodSync(path.join(project, "shut"), 0o000);
    locked.push(path.join(project, "shut"));
    expect(askHoldFor({ home, project, ...dirs(home) })?.code).toBe("project_not_readable");
    expect(
      refusal(() =>
        askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) }),
      ),
    ).toBe("project_not_readable");
  });
  it("both new reasons are hold reasons and protocol reason codes", () => {
    for (const r of ["name_not_supported", "project_not_readable"]) {
      expect(ASK_HOLD_REASONS as readonly string[]).toContain(r);
      expect(LEVEL_UNSUPPORTED_REASONS as readonly string[]).toContain(r);
    }
  });
});

describe("whitespace at the edge of a name, and control characters", () => {
  it("the name `tsp ` with, trailing whitespace, a leading tab or no-break space, a newline: name_not_supported", () => {
    for (const name of ["tsp ", "tab\t", "\tlead", "new\nline", "nbsp\u00a0", "\u00a0lead"]) {
      const home = path.join(tmp, `hb-${Buffer.from(name).toString("hex")}`);
      const project = path.join(home, "code", "p");
      fs.mkdirSync(project, { recursive: true });
      fs.mkdirSync(path.join(home, "code", name));
      expect(
        refusal(() =>
          askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) }),
        ),
        JSON.stringify(name),
      ).toBe("name_not_supported");
    }
  });
  it("spaces inside a name stay fine (`My Code`, `other repo`)", () => {
    const home = path.join(tmp, "hb-ok");
    const project = path.join(home, "My Code", "p");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(home, "My Code", "other repo"));
    expect(
      refusal(() =>
        askBoundaryRules({ home, project, ...dirs(home), list: (d) => fs.readdirSync(d) }),
      ),
    ).toBeUndefined();
  });
});

describe("deny rules preserve leading ASCII spaces in path components", () => {
  it("denies siblings with leading spaces beside a project under a folder with a leading space", () => {
    const home = path.join(tmp, "hc");
    const project = path.join(home, " workspace", "code", "p");
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(path.join(home, " workspace", "code", " Example Project"));
    fs.mkdirSync(path.join(home, " Example Project"));
    const rules = askBoundaryRules({
      home,
      project,
      ...dirs(home),
      list: (d) => fs.readdirSync(d),
    });
    expect(rules).toContain(`Read(/${path.join(home, " workspace", "code", " Example Project")})`);
    expect(rules).toContain(`Read(/${path.join(home, " Example Project")})`);
  });
  it("accepts a volume path with a leading space in the project name", () => {
    expect(ruleSafePath("/Volumes/Example Disk/ Example Project")).toBe(true);
  });
});
