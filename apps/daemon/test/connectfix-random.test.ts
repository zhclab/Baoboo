// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getApp } from "../src/adapters/apps/index.js";
import { locate, parseJsonc, removeEntry, writeEntry } from "../src/adapters/connect.js";
import { removeMember, setMember } from "../src/adapters/json-edit.js";

let seed = 1222;
const rand = (n: number): number => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return (seed >>> 8) % n;
};
const pick = (list: string[]): string => list[rand(list.length)]!;
const gap = (): string =>
  pick(["", "", " ", "\n", "\n  ", "/* http://a */", '/* " , } */', ' // c, } "q\n', "\n\t"]);

function container(depth: number, object: boolean): string {
  const n = rand(3);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const name = i === 0 ? pick(["mcpServers", "k0", "z"]) : `k${i}`;
    const key = object ? `"${name}"${gap()}:${gap()}` : "";
    parts.push(gap() + key + value(depth + 1) + gap());
  }
  const trailing = n > 0 && rand(4) === 0 ? "," : "";
  return (object ? "{" : "[") + parts.join(",") + trailing + gap() + (object ? "}" : "]");
}

function value(depth: number): string {
  const kind = rand(depth > 2 ? 3 : 5);
  if (kind === 0) return "1";
  if (kind === 1) return '"a//b\\"/*"';
  if (kind === 2) return "true";
  return container(depth, kind === 3);
}

type Doc = { mcpServers?: unknown } & Record<string, unknown>;
const entry = { command: "x", args: ["a"] };

describe("adding then removing Baoboo's member", () => {
  it("gives the same bytes, with both texts parsing and every other key unchanged", () => {
    let checked = 0;
    for (let run = 0; run < 5000; run++) {
      const text = gap() + container(0, true);
      const before = parseJsonc(text) as Doc;
      const servers = before.mcpServers;
      if (
        servers !== undefined &&
        (typeof servers !== "object" || Array.isArray(servers) || !servers)
      )
        continue;
      checked++;
      const added = setMember(text, ["mcpServers", "baoboo"], entry);
      expect(parseJsonc(added), text).toEqual({
        ...before,
        mcpServers: { ...(servers as object | undefined), baoboo: entry },
      });
      let back = removeMember(added, ["mcpServers", "baoboo"]);
      if (servers === undefined) back = removeMember(back, ["mcpServers"]);
      expect(back).toBe(text);
    }
    expect(checked).toBeGreaterThan(3000);
  });
});

function standIn(id: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cs032-rand-"));
  const t = getApp(id)!.config!;
  const where = { home, env: {} };
  const file = locate(t, where).file;
  return {
    t,
    where,
    file,
    start(text: string) {
      fs.rmSync(home, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    },
    done: () => fs.rmSync(home, { recursive: true, force: true }),
  };
}

describe("the person's own entries, added, changed and deleted while connected", () => {
  it("JSON: exactly theirs survive disconnect", () => {
    const at = standIn("cursor");
    const starts = [
      "",
      "{}",
      '{\n  "theme": "x"\n}\n',
      '{"mcpServers":{}}',
      '{"mcpServers":{"mine0":{"command":"m"}}}',
    ];
    try {
      for (let run = 0; run < 300; run++) {
        const own = pick(starts);
        at.start(own);
        writeEntry(at.t, entry, at.where);
        for (let op = rand(4); op >= 0; op--) {
          let text = fs.readFileSync(at.file, "utf8");
          const name = `mine${rand(3)}`;
          const kind = rand(5);
          if (kind < 2) text = setMember(text, ["mcpServers", name], { command: `c${rand(9)}` });
          else if (kind === 2) text = removeMember(text, ["mcpServers", name]);
          else if (kind === 3) text = setMember(text, [`set${rand(3)}`], rand(9));
          else text = JSON.stringify(JSON.parse(text), null, 2) + "\n";
          fs.writeFileSync(at.file, text);
        }
        const before = JSON.parse(fs.readFileSync(at.file, "utf8")) as Doc;
        const theirs = { ...(before.mcpServers as Record<string, unknown>) };
        delete theirs.baoboo;
        expect(removeEntry(at.t, at.where).verified).toBe(true);
        const left = fs.readFileSync(at.file, "utf8");
        const after = (left.trim() ? JSON.parse(left) : {}) as Doc;
        const { mcpServers: listBefore, ...restBefore } = before;
        const { mcpServers: listAfter, ...restAfter } = after;
        expect(listBefore).toBeDefined();
        expect(listAfter ?? {}, own + JSON.stringify(before)).toEqual(theirs);
        expect(restAfter).toEqual(restBefore);
      }
    } finally {
      at.done();
    }
  });

  it("JSONC: their comment in the list keeps the list", () => {
    const at = standIn("zed");
    try {
      at.start("{}");
      writeEntry(at.t, entry, at.where);
      const list = `"${at.t.key[0]}": {`;
      const text = fs.readFileSync(at.file, "utf8").replace(list, `${list} // mine`);
      fs.writeFileSync(at.file, text);
      removeEntry(at.t, at.where);
      expect(fs.readFileSync(at.file, "utf8")).toContain("// mine");
    } finally {
      at.done();
    }
  });

  it("TOML: exactly theirs survive disconnect, marker lines inside their strings too", () => {
    const at = standIn("codex");
    const quoted = (n: number) => `note${n} = ${pick(['"""', "'''"])}\n`;
    const example = (n: number) => {
      const open = quoted(n);
      return `${open}# >>> baoboo managed (baoboo connect) >>>\nexample = ${n}\n# <<< baoboo managed <<<\n${open.slice(-4, -1)}\n`;
    };
    const table = (name: string) => `\n[mcp_servers.${name}]\ncommand = "c${rand(9)}"\n`;
    const bare = (text: string) => text.replace(/\s/g, "");
    try {
      for (let run = 0; run < 300; run++) {
        const keys: string[] = [];
        const tables = new Map<string, string>();
        for (let i = rand(3); i > 0; i--) keys.push(rand(2) ? example(i) : `k${i} = ${i} # it's\n`);
        const own = keys.join("") + [...tables.values()].join("");
        at.start(own);
        expect(writeEntry(at.t, entry, at.where).verified, own).toBe(true);
        const block = fs.readFileSync(at.file, "utf8").slice(own ? own.length + 1 : 0);
        expect(fs.readFileSync(at.file, "utf8").startsWith(own), own).toBe(true);
        for (let op = rand(5); op > 0; op--) {
          const name = `mine${rand(3)}`;
          if (rand(4) === 0) keys.push(example(10 + op));
          else if (rand(3) === 0) tables.delete(name);
          else tables.set(name, table(name));
        }
        const above = keys.join("");
        const below = [...tables.values()].join("");
        fs.writeFileSync(at.file, above + (above ? "\n" : "") + block + below);
        if (rand(2)) writeEntry(at.t, { ...entry, args: ["new"] }, at.where);
        expect(removeEntry(at.t, at.where).verified).toBe(true);
        expect(bare(fs.readFileSync(at.file, "utf8"))).toBe(bare(above + below));
      }
    } finally {
      at.done();
    }
  });
});
