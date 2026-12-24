// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPS, getApp } from "../src/adapters/apps/index.js";
import {
  entryPresent,
  locate,
  parseJsonc,
  removeEntry,
  writeEntry,
} from "../src/adapters/connect.js";
import { tomlDefines } from "../src/adapters/toml-keys.js";
import { disconnectCommand } from "../src/commands/connect.js";
import { recordWritten } from "../src/adapters/host-locations.js";
import { preAllowSetupTools, removePreAllowedTools } from "../src/commands/preallow.js";
import { locateHostConfig } from "../src/core/host-config.js";
import {
  removeInstructionBlock,
  removeReplyRules,
  writeInstructionBlock,
  writeReplyRules,
} from "../src/session-bind/effects.js";

let home: string;
beforeEach(() => void (home = fs.mkdtempSync(path.join(os.tmpdir(), "cs032-own-"))));
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const ENTRY = { command: "/usr/local/bin/node", args: ["/opt/b.mjs", "mcp"], env: { A: "b" } };
const where = () => ({ home, env: {} });
const fileOf = (id: string): string => {
  const f = locate(getApp(id)!.config!, where()).file;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  return f;
};
const read = (f: string): string => fs.readFileSync(f, "utf8");

const odd = (key: string[]): Record<string, string[]> => {
  const open = key.map((k) => `{\n    "${k}": `).join("");
  const close = "\n}".repeat(key.length);
  const json = [
    "",
    "{}",
    "{}\n",
    "{\n}\n",
    '{"a":", }","b":"\\"}","c":[1,2]}',
    '{\r\n\t"a": "x{, }"\r\n}\r\n',
    `${open}{}${close}\n`,
    `${open}{ "other": { "command": "o" } }${close}`,
    `${open}{\n        "other": {\n            "command": ", ]"\n        }\n    }${close}\n`,
  ];
  return {
    json,
    jsonc: [
      ...json,
      '// mine\n{\n  /* keep , } */\n  "a": 1, // one\n}\n',
      "{ // only a comment\n}\n",
      `{\n  "${key[0]}": {\n    // my servers\n  },\n}\n`,
    ],
    "toml-block": [
      "",
      'model = "x"\n',
      'model = "x"',
      'a = ", }"\n\n\n\nb = """\n# >>> \n"""\n',
      '# c\r\n[mcp_servers."other"]\r\ncommand = "o"\r\n',
      "x = 1\n\n",
    ],
  };
};

describe("connect then disconnect leaves the bytes as they were", () => {
  for (const app of APPS.filter((a) => a.config)) {
    const t = app.config!;
    it(app.id, () => {
      const file = fileOf(app.id);
      for (const own of odd(t.key)[t.format]!) {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, own);
        expect(writeEntry(t, ENTRY, where()).verified, own).toBe(true);
        writeEntry(t, { ...ENTRY, args: ["new"] }, where());
        expect(removeEntry(t, where()).verified, own).toBe(true);
        expect(read(file)).toBe(own);
      }
    });

    it(`${app.id}: a link and a folder that can't be written`, () => {
      const file = fileOf(app.id);
      const own = odd(t.key)[t.format]![1]!;
      const target = path.join(home, "kept", "settings");
      fs.mkdirSync(path.dirname(target));
      fs.writeFileSync(target, own);
      fs.symlinkSync(target, file);
      writeEntry(t, ENTRY, where());
      removeEntry(t, where());
      expect(fs.lstatSync(file).isSymbolicLink()).toBe(true);
      expect(read(target)).toBe(own);
      fs.chmodSync(path.dirname(target), 0o500);
      try {
        expect(() => writeEntry(t, ENTRY, where())).toThrow();
        expect(read(target)).toBe(own);
      } finally {
        fs.chmodSync(path.dirname(target), 0o700);
      }
    });
  }
});

describe("strings, spellings and markers", () => {
  it("a string that looks like a trailing comma keeps every character", () => {
    expect(parseJsonc('{"a": "x{, }", "b": [", ]",], }')).toEqual({ a: "x{, }", b: [", ]"] });
  });

  const spellings = [
    "[mcp_servers.baoboo]\ncommand = 'x'\n",
    '[ mcp_servers . "baoboo" ]\ncommand = "x"\n',
    '[mcp_servers]\nbaoboo = { command = "x" }\n',
    '[mcp_servers]\n"baoboo".command = "x"\n',
    'mcp_servers.baoboo.command = "x"\n',
    'mcp_servers = { other = { command = "x" } }\n',
  ];
  it("another spelling of the entry is found, never doubled", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    for (const own of spellings) {
      fs.writeFileSync(file, own);
      expect(() => writeEntry(t, ENTRY, where()), own).toThrow(/Baoboo/);
      expect(read(file)).toBe(own);
    }
    expect(tomlDefines('a = """\n[mcp_servers.baoboo]\n"""\n', ["mcp_servers", "baoboo"])).toBe(
      undefined,
    );
  });

  it("an entry without Baoboo's marker lines is named, not reported as nothing", () => {
    const file = fileOf("codex");
    const own = '# >>> gone\n[mcp_servers.baoboo]\ncommand = "x"\n';
    fs.writeFileSync(file, own);
    const out: string[] = [];
    expect(() =>
      disconnectCommand({
        home: path.join(home, ".baoboo"),
        app: "codex",
        userHome: home,
        env: {},
        out: (l) => out.push(l),
      }),
    ).toThrow(/still set up/);
    expect(out.join("\n")).toContain(file);
    expect(out.join("\n")).not.toContain("nothing to remove");
    expect(read(file)).toBe(own);
  });

  it("TOML: a long escape in a quoted key is read as its letter", () => {
    const path_ = ["mcp_servers", "baoboo"];
    expect(tomlDefines('[mcp_servers."\\U00000062aoboo"]\n', path_)).toBe("entry");
    expect(tomlDefines('[mcp_servers."\\\\U00000062aoboo"]\n', path_)).toBe(undefined);
    expect(tomlDefines('"\\UFFFFFFFF" = 1\n', path_)).toBe(undefined);
  });

  it("TOML: writing again keeps every byte around the block", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    writeEntry(t, ENTRY, where());
    const block = read(file).trimEnd();
    for (const tail of ["\r\nmine = 1\r\n", " # note", "\n\n[other]\nx = 1"]) {
      fs.writeFileSync(file, `a = 1\r\n\n${block}${tail}`);
      expect(writeEntry(t, { ...ENTRY, args: ["new"] }, where()).verified).toBe(true);
      expect(read(file).startsWith("a = 1\r\n\n# >>>")).toBe(true);
      expect(read(file).slice(read(file).indexOf("# <<< baoboo managed <<<") + 24)).toBe(tail);
    }
  });

  it("TOML: a file with a quote left open is left alone", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    for (const own of ['a = """\nunfinished\n', "a = [1,\n"]) {
      fs.writeFileSync(file, own);
      expect(() => writeEntry(t, ENTRY, where())).toThrow(/left the file alone/);
      expect(read(file)).toBe(own);
    }
  });

  it("TOML: marker lines inside a string are the person's text", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    const own =
      'note = """\n# >>> baoboo managed (baoboo connect) >>>\nexample\n# <<< baoboo managed <<<\n"""\n';
    fs.writeFileSync(file, own);
    expect(removeEntry(t, where()).changed).toBe(false);
    expect(read(file)).toBe(own);
    expect(writeEntry(t, ENTRY, where()).verified).toBe(true);
    expect(read(file).startsWith(own)).toBe(true);
    removeEntry(t, where());
    expect(read(file)).toBe(own);
  });

  it("TOML: a quote left open above the block is not reported as removed", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    writeEntry(t, ENTRY, where());
    const broken = `a = """\n${read(file)}`;
    fs.writeFileSync(file, broken);
    expect(removeEntry(t, where()).verified).toBe(false);
    expect(read(file)).toBe(broken);
  });

  it("TOML: a BEGIN line left alone above the block keeps what follows it", () => {
    const t = getApp("codex")!.config!;
    const file = fileOf("codex");
    const own = "# >>> baoboo managed (baoboo connect) >>>\nmine = 1\n";
    fs.writeFileSync(file, own);
    writeEntry(t, ENTRY, where());
    removeEntry(t, where());
    expect(read(file)).toBe(own);
  });
});

describe("the folder of the reply rules", () => {
  const dir = () => path.join(home, ".claude");

  it("stays when the person had it, and goes when Baoboo made it", () => {
    fs.mkdirSync(dir());
    removeReplyRules(writeReplyRules(home, "claude-code")!);
    expect(fs.readdirSync(dir())).toEqual([]);
    fs.rmdirSync(dir());
    removeReplyRules(writeReplyRules(home, "claude-code")!);
    expect(fs.existsSync(dir())).toBe(false);
  });

  it("goes with the last of two AIs when the first one made it", () => {
    const ai = (id: string) => ({ home: path.join(home, ".baoboo"), ai: id });
    fs.mkdirSync(path.join(home, ".baoboo"));
    const one = writeReplyRules(home, "claude-code", ai("one"))!;
    const two = writeReplyRules(home, "claude-code", ai("two"))!;
    removeReplyRules(one, ai("one"));
    removeReplyRules(two, ai("two"));
    expect(fs.existsSync(dir())).toBe(false);
  });
});

describe("project files", () => {
  const block = (file: string) =>
    writeInstructionBlock(home, path.basename(file), "Bao", "collaborate", "bao-one");

  it("the instruction block goes without a trace, whatever the file ended with", () => {
    const file = path.join(home, "CLAUDE.local.md");
    for (const own of ["x", "x\n", "x\n\n", "x\n\n\n\n", "a\r\n"]) {
      fs.writeFileSync(file, own);
      removeInstructionBlock(block(file));
      expect(read(file)).toBe(own);
    }
  });

  it("two AIs stopping in either order leave the same bytes, with or without a last line end", () => {
    const file = path.join(home, "CLAUDE.local.md");
    const share = (ai: string) =>
      writeInstructionBlock(home, "CLAUDE.local.md", ai, "collaborate", ai);
    for (const own of ["notes", "notes\n", "notes\n\n", "a\r\nb", ""])
      for (const firstOut of [0, 1]) {
        fs.writeFileSync(file, own);
        const shares = [share("bao-one"), share("bao-two")];
        share("bao-one");
        removeInstructionBlock(shares[firstOut]!);
        removeInstructionBlock(shares[1 - firstOut]!);
        expect(read(file), JSON.stringify([own, firstOut])).toBe(own);
      }
  });

  it("a block whose END was deleted never takes the text up to a later END", () => {
    const file = path.join(home, "CLAUDE.local.md");
    const broken = "<!-- BAOBOO:BEGIN ai=bao-one (old) -->\nmy notes\n";
    fs.writeFileSync(file, broken);
    const r = block(file);
    expect(read(file)).toContain("my notes");
    removeInstructionBlock(r);
    expect(read(file)).toBe(broken);
  });

  it("an odd `permissions` is left alone and said", () => {
    const file = path.join(home, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(file));
    for (const own of ['{"permissions":{"allow":"all"}}', '{"permissions":[1]}']) {
      fs.writeFileSync(file, own);
      expect(() => writeReplyRules(home, "claude-code")).toThrow(/left it alone/);
      expect(read(file)).toBe(own);
    }
  });
});

describe("broken files and per-system paths", () => {
  it("one broken file is named and the others are still disconnected", () => {
    const t = getApp("cursor")!.config!;
    const good = fileOf("cursor");
    writeEntry(t, ENTRY, { home });
    const other = path.join(home, "other");
    fs.mkdirSync(other);
    const broken = path.join(other, "mcp.json");
    fs.writeFileSync(broken, "{ not json");
    recordWritten(path.join(home, ".baoboo"), {
      key: "cursor",
      file: broken,
      via: "flag",
      measured: false,
    });
    const lines: string[] = [];
    expect(() =>
      disconnectCommand({
        home: path.join(home, ".baoboo"),
        app: "cursor",
        userHome: home,
        env: {},
        out: (l) => lines.push(l),
      }),
    ).toThrow(/may still be/);
    expect(lines.join("\n")).toContain(broken);
    expect(entryPresent(t, good)).toBe(false);
  });

  it("on Linux each app gets its Linux path, on a Mac its Mac path", () => {
    for (const [key, linux] of [
      ["claudeDesktop", ".config/Claude/claude_desktop_config.json"],
      ["vscode", ".config/Code/User/mcp.json"],
      ["jan", ".local/share/Jan/data/mcp_config.json"],
    ] as const) {
      const at = (platform: NodeJS.Platform) =>
        locateHostConfig(key, { env: {}, home: "/h", platform }).file;
      expect(at("linux")).toBe(`/h/${linux}`);
      expect(at("darwin")).toContain("/h/Library/Application Support/");
    }
  });
});

describe("a settings link that points elsewhere by disconnect", () => {
  const t = () => getApp("cursor")!.config!;
  const own = '{\n  "theme": "dark"\n}\n';
  const other = '{"mcpServers":{"mine":{"command":"m"}}}';
  const out: string[] = [];
  const disconnect = () =>
    disconnectCommand({
      home: path.join(home, ".baoboo"),
      app: "cursor",
      userHome: home,
      env: {},
      out: (l) => out.push(l),
    });
  const connect = () => {
    writeEntry(t(), ENTRY, where());
    recordWritten(path.join(home, ".baoboo"), locate(t(), where()));
  };
  const linked = () => {
    const link = fileOf("cursor");
    const [first, second] = ["first", "second"].map((d) => path.join(home, d, "mcp.json"));
    for (const f of [first!, second!]) fs.mkdirSync(path.dirname(f));
    fs.writeFileSync(first!, own);
    fs.writeFileSync(second!, other);
    fs.symlinkSync(first!, link);
    connect();
    const retarget = () => {
      fs.rmSync(link);
      fs.symlinkSync(second!, link);
    };
    return { first: first!, second: second!, retarget };
  };
  beforeEach(() => void (out.length = 0));

  it("cleans the file it wrote and leaves the new one alone", () => {
    const l = linked();
    l.retarget();
    const before = fs.statSync(l.second).ino;
    disconnect();
    expect(read(l.first)).toBe(own);
    expect(read(l.second)).toBe(other);
    expect(fs.statSync(l.second).ino).toBe(before);
  });

  it("names the file it cannot clean, and cleans it the next time", () => {
    const l = linked();
    l.retarget();
    fs.chmodSync(path.dirname(l.first), 0o500);
    try {
      expect(disconnect).toThrow(/may still be/);
      expect(out.join("\n")).toContain(l.first);
    } finally {
      fs.chmodSync(path.dirname(l.first), 0o700);
    }
    disconnect();
    expect(read(l.first)).toBe(own);
  });

  it("connected again after the change: both files are cleaned", () => {
    const l = linked();
    l.retarget();
    connect();
    disconnect();
    expect(read(l.first)).toBe(own);
    expect(read(l.second)).toBe(other);
  });
});

describe("a byte-order mark", () => {
  const BOM = "\uFEFF";
  it("is parsed past and kept, in an app's settings file", () => {
    for (const app of APPS.filter((a) => a.config)) {
      const t = app.config!;
      const file = fileOf(app.id);
      for (const own of odd(t.key)[t.format]!) {
        fs.rmSync(path.dirname(file), { recursive: true, force: true });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, BOM + own);
        expect(writeEntry(t, ENTRY, where()).verified, own).toBe(true);
        expect(read(file).startsWith(BOM), own).toBe(true);
        expect(removeEntry(t, where()).verified, own).toBe(true);
        expect(read(file), app.id).toBe(BOM + own);
      }
    }
  });

  it("is parsed past and kept, where Baoboo adds allow rules", () => {
    const own = BOM + JSON.stringify({ theme: "dark" }, null, 2) + "\n";
    const file = path.join(home, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, own);
    const r = writeReplyRules(home, "claude-code")!;
    expect(r.rules.length).toBeGreaterThan(0);
    expect(read(file).startsWith(BOM)).toBe(true);
    removeReplyRules(r);
    expect(read(file)).toBe(own);

    const records = path.join(home, ".baoboo");
    expect(preAllowSetupTools(records, file)).toBe("added");
    expect(read(file).startsWith(BOM)).toBe(true);
    removePreAllowedTools(records);
    expect(read(file)).toBe(own);
  });
});
