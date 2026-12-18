// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { APPS } from "../src/adapters/apps/index.js";
import { SERVER_NAME, removeEntry, targetPath, writeEntry } from "../src/adapters/connect.js";
import { makeTempDir } from "../src/core/host-paths.js";
import { watchedBaobooEntries, watchRealConfig } from "./global-real-config-watch.js";

const made: string[] = [];
const home = (): string => {
  const d = fs.realpathSync(makeTempDir("scratch-config-"));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const own = { command: "baoboo", args: ["mcp"] };
const writeJson = (f: string, j: unknown): void => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(j, null, 2));
};

describe("the baoboo entry of every app connect can write", () => {
  it("user level: the owner's ~/.claude.json mcpServers.baoboo removed fails the run", () => {
    const h = home();
    writeJson(path.join(h, ".claude.json"), { mcpServers: { baoboo: own } });
    const check = watchRealConfig(h);
    writeJson(path.join(h, ".claude.json"), { mcpServers: {} });
    expect(check).toThrow(/baoboo entry[\s\S]*claude-code[\s\S]*removed/);
  });

  it("project level: projects[p].mcpServers.baoboo removed or changed fails the run; another project server is only reported", () => {
    const h = home();
    const cfg = (b: unknown, other = "x") =>
      writeJson(path.join(h, ".claude.json"), {
        projects: {
          "/Users/o/app": {
            mcpServers: { ...(b ? { baoboo: b } : {}), other: { command: other } },
          },
        },
      });
    cfg(own);
    let check = watchRealConfig(h);
    cfg(undefined);
    expect(check).toThrow(/baoboo entry[\s\S]*projects\["\/Users\/o\/app"\][\s\S]*removed/);
    cfg(own);
    check = watchRealConfig(h);
    cfg({ command: "/opt/elsewhere/baoboo", args: ["mcp"] });
    expect(check).toThrow(/baoboo entry[\s\S]*projects\["\/Users\/o\/app"\][\s\S]*changed/);
    cfg(own);
    check = watchRealConfig(h);
    cfg(own, "y");
    expect(check).not.toThrow();
  });

  it("a non-Claude app (Cursor): its baoboo entry removed fails the run; its other servers are only reported", () => {
    const h = home();
    const f = path.join(h, ".cursor", "mcp.json");
    writeJson(f, { mcpServers: { baoboo: { type: "stdio", ...own }, other: { command: "x" } } });
    let check = watchRealConfig(h);
    writeJson(f, { mcpServers: { baoboo: { type: "stdio", ...own }, other: { command: "y" } } });
    expect(check).not.toThrow();
    check = watchRealConfig(h);
    writeJson(f, { mcpServers: { other: { command: "y" } } });
    expect(check).toThrow(/baoboo entry[\s\S]*cursor[\s\S]*\.cursor\/mcp\.json[\s\S]*removed/);
  });

  it("one source: every app in the connect list with a file is watched, at the file the connect code resolves", () => {
    const h = home();
    const watched = watchedBaobooEntries(h, {});
    for (const app of APPS.filter((a) => a.config)) {
      const file = targetPath(app.config!, h, { env: {} });
      expect(
        [...watched.keys()].some((k) => k.startsWith(`${app.id} ${file}`)),
        `${app.id} ${file}`,
      ).toBe(true);
    }
  });

  it("every app: an entry connect wrote and a test then removed fails the run, naming the app", () => {
    for (const app of APPS.filter((a) => a.config?.stdio)) {
      const h = home();
      const t = app.config!;
      fs.mkdirSync(path.dirname(targetPath(t, h, { env: {} })), { recursive: true });
      writeEntry(t, t.stdio!({ command: "baoboo", args: ["mcp"], env: {} }), {
        home: h,
        env: {},
        name: SERVER_NAME,
      });
      const check = watchRealConfig(h);
      removeEntry(t, { home: h, env: {} });
      expect(check, app.id).toThrow(new RegExp(`baoboo entry[\\s\\S]*${app.id} `));
    }
  });
});
