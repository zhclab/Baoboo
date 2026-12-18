// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  HOST_CONFIG_KEYS,
  HOST_CONFIG_VARS,
  claudeConfigDir,
  codexHomeDir,
  defaultHostConfig,
  locateHostConfig,
  realHostConfigPlaces,
  relocatedHostStateFolders,
} from "../src/core/host-config.js";
import { unsafeRunFolder } from "../src/adapters/policy.js";
import { realPlacesOf, removeHostConfigVars } from "./host-test-env.js";
import { askReadDenies } from "../src/tasks/ask-claude.js";
import { FOLDER_VARS, evaluateWrite, sanitizeChildEnv } from "../src/core/host-guard.js";
import { APPS, getApp } from "../src/adapters/apps/index.js";
import { ConfigStore } from "../src/core/config.js";
import { entryIsThere, plan, baobooCommand, writeEntry } from "../src/adapters/connect.js";
import {
  HOST_FILE_ENV,
  knownLocations,
  readHostLocations,
  seenFromToolEnv,
} from "../src/adapters/host-locations.js";
import { registerTools, unregisterTools } from "../src/commands/tools.js";
import { connectCommand, disconnectCommand } from "../src/commands/connect.js";
import { hostConnections, connectionLines } from "../src/commands/host-connections.js";
import { sessionConnectHint } from "../src/commands/bind.js";
import { noteHostStart } from "../src/commands/mcp.js";
import { backedUpFiles } from "../src/commands/doctor-hosts.js";

const dirs: string[] = [];
const tmp = (p: string): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};

function fixture() {
  const home = tmp("connect-state-");
  const userHome = tmp("connect-home-");
  const bin = tmp("connect-bin-");
  for (const b of ["claude", "codex", "baoboo"])
    fs.writeFileSync(path.join(bin, b), "#!/bin/sh\n", { mode: 0o755 });
  new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
  return { home, userHome, env: { PATH: bin, HOME: userHome } as NodeJS.ProcessEnv };
}
const read = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

describe("the resolver: one rule per host, as measured", () => {
  const home = "/h";
  it("Claude Code: CLAUDE_CONFIG_DIR replaces ~/.claude.json; literal (no ~), relative to the working folder, empty = unset", () => {
    expect(locateHostConfig("claudeCode", { env: {}, home }).file).toBe("/h/.claude.json");
    expect(locateHostConfig("claudeCode", { env: { CLAUDE_CONFIG_DIR: "" }, home }).file).toBe(
      "/h/.claude.json",
    );
    const l = locateHostConfig("claudeCode", { env: { CLAUDE_CONFIG_DIR: "/c" }, home });
    expect(l).toMatchObject({ file: "/c/.claude.json", dir: "/c", via: "env", measured: true });
    expect(
      locateHostConfig("claudeCode", { env: { CLAUDE_CONFIG_DIR: "rel" }, home, cwd: "/w" }).file,
    ).toBe("/w/rel/.claude.json");
    expect(
      locateHostConfig("claudeCode", { env: { CLAUDE_CONFIG_DIR: "~/x" }, home, cwd: "/w" }).file,
    ).toBe("/w/~/x/.claude.json");
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/c" }, home)).toBe("/c");
    expect(claudeConfigDir({}, home)).toBe("/h/.claude");
  });
  it("Codex: CODEX_HOME/config.toml; literal, relative, empty = unset", () => {
    expect(locateHostConfig("codex", { env: {}, home }).file).toBe("/h/.codex/config.toml");
    expect(locateHostConfig("codex", { env: { CODEX_HOME: "/x" }, home }).file).toBe(
      "/x/config.toml",
    );
    expect(locateHostConfig("codex", { env: { CODEX_HOME: "" }, home }).file).toBe(
      "/h/.codex/config.toml",
    );
    expect(locateHostConfig("codex", { env: { CODEX_HOME: "r" }, home, cwd: "/w" }).file).toBe(
      "/w/r/config.toml",
    );
    expect(codexHomeDir({ CODEX_HOME: "/x" }, home)).toBe("/x");
  });
  it("Gemini CLI: GEMINI_CLI_HOME stands for the home; XDG has no effect", () => {
    expect(locateHostConfig("gemini", { env: { GEMINI_CLI_HOME: "/g" }, home }).file).toBe(
      "/g/.gemini/settings.json",
    );
    expect(locateHostConfig("gemini", { env: { XDG_CONFIG_HOME: "/x" }, home }).file).toBe(
      "/h/.gemini/settings.json",
    );
  });
  it("Qwen Code: QWEN_HOME/settings.json, ~ expanded", () => {
    expect(locateHostConfig("qwen", { env: { QWEN_HOME: "~/q" }, home }).file).toBe(
      "/h/q/settings.json",
    );
    expect(locateHostConfig("qwen", { env: {}, home }).file).toBe("/h/.qwen/settings.json");
  });
  it("OpenCode: XDG_CONFIG_HOME moves the global file; OPENCODE_CONFIG(_DIR) only add one, so they do not", () => {
    expect(locateHostConfig("opencode", { env: { XDG_CONFIG_HOME: "/x" }, home }).file).toBe(
      "/x/opencode/opencode.json",
    );
    expect(
      locateHostConfig("opencode", {
        env: { OPENCODE_CONFIG_DIR: "/o", OPENCODE_CONFIG: "/o/a.json" },
        home,
      }).file,
    ).toBe("/h/.config/opencode/opencode.json");
  });
  it("an unmeasured host keeps its default; a documented variable that may move it makes the location uncertain", () => {
    expect(locateHostConfig("cursor", { env: {}, home })).toMatchObject({
      file: "/h/.cursor/mcp.json",
      measured: false,
    });
    expect(
      locateHostConfig("cline", { env: { CLINE_MCP_SETTINGS_PATH: "/c.json" }, home }).uncertain,
    ).toEqual(["CLINE_MCP_SETTINGS_PATH"]);
    expect(locateHostConfig("kimi", { env: { KIMI_CODE_HOME: "/k" }, home }).uncertain).toEqual([
      "KIMI_CODE_HOME",
    ]);
    expect(locateHostConfig("zed", { env: { XDG_CONFIG_HOME: "/x" }, home }).uncertain).toEqual([
      "XDG_CONFIG_HOME",
    ]);
  });
  it("--config-dir: the owner names the folder (~ expanded); a host without such a setting refuses it", () => {
    expect(
      locateHostConfig("claudeCode", { env: { CLAUDE_CONFIG_DIR: "/a" }, home, configDir: "~/b" }),
    ).toMatchObject({ file: "/h/b/.claude.json", via: "flag" });
    expect(() => locateHostConfig("cursor", { env: {}, home, configDir: "/x" })).toThrow(
      /--config-dir/,
    );
  });
  it("every app preset names a host the resolver knows (no preset carries a path of its own)", () => {
    for (const a of APPS)
      if (a.config) {
        expect(HOST_CONFIG_KEYS, a.id).toContain(a.config.host);
        expect("path" in a.config, a.id).toBe(false);
      }
  });
});

describe("guard: no code path builds a host settings path except through the resolver", () => {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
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
  it("the old template table and its expander are gone, and only the resolver names the hosts' files and variables", () => {
    const files = walk(src).filter((f) => !f.endsWith(path.join("core", "host-config.ts")));
    const bad: string[] = [];
    const names = [
      /\bTOOL_CONFIG\b/,
      /\btoolConfigPath\b/,
      /["'`](mcp_config\.json|opencode\.json|cline_mcp_settings\.json|claude_desktop_config\.json)["'`]/,
      /\benv\.(CLAUDE_CONFIG_DIR|CODEX_HOME|GEMINI_CLI_HOME|QWEN_HOME|KIMI_CODE_HOME)\b(?!\s*=[^=])/,
      /\benv\[\s*["'`](CLAUDE_CONFIG_DIR|CODEX_HOME|GEMINI_CLI_HOME|QWEN_HOME)["'`]/,
    ];
    for (const f of files) {
      const text = fs
        .readFileSync(f, "utf8")
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
      text.forEach((l, i) => {
        if (names.some((r) => r.test(l)))
          bad.push(`${path.relative(src, f)}:${i + 1}: ${l.trim()}`);
      });
    }
    const allowed = (b: string): boolean =>
      b.startsWith(`core${path.sep}host-guard.ts:`) ||
      (b.startsWith(`adapters${path.sep}presets${path.sep}agy.ts:`) &&
        b.endsWith('exclude: ["mcp_config.json"],'));
    expect(bad.filter((b) => !allowed(b))).toEqual([]);
  });
  it("the child-env sanitizer knows every variable that moves a host's settings", () => {
    for (const v of HOST_CONFIG_VARS) expect(FOLDER_VARS as readonly string[], v).toContain(v);
  });
});

describe("the LEAK guard knows every resolved location", () => {
  it("a CLAUDE_CONFIG_DIR outside the home is a protected place; a test write to it is refused", () => {
    const places = realHostConfigPlaces(
      { CLAUDE_CONFIG_DIR: "/srv/cc", CODEX_HOME: "/srv/cx", GEMINI_CLI_HOME: "/srv/g" },
      "/home/u",
    );
    expect(places).toEqual(
      expect.arrayContaining(["/srv/cc", "/srv/cx", "/srv/g", "/home/u/.claude.json"]),
    );
    const cfg = { roots: ["/r/run"], protectedHomes: places, protectedTmps: [] };
    expect(() => evaluateWrite(cfg, "fs.writeFileSync", "/srv/cc/.claude.json")).toThrow();
    expect(() => evaluateWrite(cfg, "fs.writeFileSync", "/r/run/.claude.json")).not.toThrow();
  });
  it("this run: the variables are ABSENT and the real places are recorded", () => {
    for (const v of HOST_CONFIG_VARS) expect(v in process.env, v).toBe(false);
    expect(process.env.BAOBOO_TEST_REAL_HOST_PLACES).toBeTruthy();
  });
  it("the run removes the variables (never sets them empty), except the names an opt-in real-host run keeps", () => {
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: "/c",
      QWEN_HOME: "/q",
      XDG_CONFIG_HOME: "/x",
      PATH: "/b",
    };
    removeHostConfigVars(env, ["CLAUDE_CONFIG_DIR"]);
    expect(env).toEqual({ CLAUDE_CONFIG_DIR: "/c", PATH: "/b" });
  });
  it("the real places are taken from the environment BEFORE any scrub (the e2e config scrubs first)", () => {
    expect(realPlacesOf({ CLAUDE_CONFIG_DIR: "/srv/cc", HOME: "/home/u" })).toContain("/srv/cc");
  });
  it("a child never gets a host variable that points at a protected place", () => {
    const cfg = {
      roots: ["/r/run"],
      protectedHomes: ["/real"],
      protectedTmps: [],
      decoyEnv: { HOME: "/r/run/home" },
    };
    const env = sanitizeChildEnv(cfg, { GEMINI_CLI_HOME: "/real/g", QWEN_HOME: "/r/run/q" }, {});
    expect(env.GEMINI_CLI_HOME).toBeUndefined();
    expect(env.QWEN_HOME).toBe("/r/run/q");
  });
});

describe("writers follow the environment the host runs with", () => {
  it("pair/setup (registerTools) inside a conversation with CLAUDE_CONFIG_DIR writes THAT .claude.json, reads it back and says so", () => {
    const { home, userHome, env } = fixture();
    const cfgDir = tmp("connect-config-");
    const r = registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: cfgDir },
      userHome,
      hosts: ["claude-code"],
    })[0]!;
    const file = path.join(cfgDir, ".claude.json");
    expect(r).toMatchObject({ ok: true, file });
    expect(r.message).toContain(file);
    expect(fs.existsSync(path.join(userHome, ".claude.json"))).toBe(false);
    const e = read(file).mcpServers.baoboo;
    expect(e.args.slice(-1)).toEqual(["mcp"]);
    expect(e.env[HOST_FILE_ENV]).toBe(file);
    expect(readHostLocations(home).written).toEqual([
      expect.objectContaining({ key: "claudeCode", file, dir: cfgDir, via: "env" }),
    ]);
  });
  it("Codex with CODEX_HOME: writes $CODEX_HOME/config.toml; a CODEX_HOME that does not exist is refused (Codex would not start)", () => {
    const { home, userHome, env } = fixture();
    const ch = tmp("connect-codex-");
    const ok = registerTools({ home, env: { ...env, CODEX_HOME: ch }, userHome, hosts: ["codex"] });
    expect(ok[0]).toMatchObject({ ok: true, file: path.join(ch, "config.toml") });
    expect(fs.readFileSync(path.join(ch, "config.toml"), "utf8")).toContain("[mcp_servers.baoboo]");
    const missing = registerTools({
      home,
      env: { ...env, CODEX_HOME: path.join(ch, "nope") },
      userHome,
      hosts: ["codex"],
    });
    expect(missing[0]!.ok).toBe(false);
    expect(missing[0]!.message).toMatch(/does not exist/);
    expect(fs.existsSync(path.join(ch, "nope"))).toBe(false);
  });
  it("an unmeasured host whose documented variable is set: nothing is written", () => {
    const userHome = tmp("connect-home-");
    const app = getApp("cline")!;
    const p = plan(app, { mode: "stdio", cmd: baobooCommand({ env: {}, command: "baoboo" }) });
    expect(() =>
      writeEntry(app.config!, p.entry!, {
        home: userHome,
        env: { CLINE_MCP_SETTINGS_PATH: path.join(userHome, "x.json") },
      }),
    ).toThrow(/has not checked/);
    expect(fs.readdirSync(userHome)).toEqual([]);
  });
  it("connect run outside a conversation: shows the locations it can see, connects the default, says which file and that it read it back", () => {
    const { home, userHome, env } = fixture();
    const other = tmp("connect-other-");
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: other },
      userHome,
      hosts: ["claude-code"],
    });
    const lines: string[] = [];
    connectCommand({
      home,
      app: "claude-code",
      env,
      userHome,
      command: "baoboo",
      out: (l) => lines.push(l),
    });
    const def = path.join(userHome, ".claude.json");
    expect(lines.join("\n")).toContain(`${def}  <- this one`);
    expect(lines.join("\n")).toContain(path.join(other, ".claude.json"));
    expect(lines.join("\n")).toContain(`'s settings (${def}).`);
    expect(lines.join("\n")).toContain("when CLAUDE_CONFIG_DIR is not set");
    expect(lines.join("\n")).toContain("--config-dir");
    const third = tmp("connect-third-");
    const l2: string[] = [];
    connectCommand({
      home,
      app: "claude-code",
      env,
      userHome,
      command: "baoboo",
      configDir: third,
      out: (l) => l2.push(l),
    });
    expect(l2.join("\n")).toContain(`'s settings (${path.join(third, ".claude.json")}).`);
  });
  it("read-back: an entry that differs from the one meant is not 'there'", () => {
    const userHome = tmp("connect-home-");
    const app = getApp("claude-code")!;
    const f = path.join(userHome, ".claude.json");
    fs.writeFileSync(f, JSON.stringify({ mcpServers: { baoboo: { command: "other", args: [] } } }));
    expect(entryIsThere(app.config!, f, { command: "baoboo", args: ["mcp"] })).toBe(false);
    fs.writeFileSync(f, "{not json");
    expect(entryIsThere(app.config!, f, { command: "baoboo", args: ["mcp"] })).toBe(false);
  });
});

describe("removal follows the record: every location Baoboo wrote, and nothing else", () => {
  it("uninstall removes Baoboo's entry from each written location, keeps the owner's other entries and files", () => {
    const { home, userHome, env } = fixture();
    const a = tmp("connect-agent-a-");
    const b = tmp("connect-agent-b-");
    for (const d of [a, b])
      fs.writeFileSync(
        path.join(d, ".claude.json"),
        JSON.stringify({ mcpServers: { mine: { command: "x", args: [] } } }),
      );
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: a },
      userHome,
      hosts: ["claude-code"],
    });
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: b },
      userHome,
      hosts: ["claude-code"],
    });
    registerTools({ home, env, userHome, hosts: ["claude-code"] });
    const notOurs = tmp("connect-foreign-");
    fs.writeFileSync(
      path.join(notOurs, ".claude.json"),
      JSON.stringify({ mcpServers: { baoboo: { command: "hand-made" } } }),
    );
    const res = unregisterTools({ home, userHome, env, hosts: ["claude-code"] });
    expect(res[0]!.ok).toBe(true);
    for (const d of [a, b, userHome]) {
      const j = read(path.join(d, ".claude.json"));
      expect(j.mcpServers.baoboo, d).toBeUndefined();
    }
    for (const d of [a, b])
      expect(read(path.join(d, ".claude.json")).mcpServers.mine).toBeDefined();
    expect(read(path.join(notOurs, ".claude.json")).mcpServers.baoboo).toEqual({
      command: "hand-made",
    });
    expect(readHostLocations(home).written).toEqual([]);
  });
  it("disconnect --config-dir removes only that location", () => {
    const { home, userHome, env } = fixture();
    const a = tmp("connect-agent-a-");
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: a },
      userHome,
      hosts: ["claude-code"],
    });
    registerTools({ home, env, userHome, hosts: ["claude-code"] });
    disconnectCommand({
      home,
      app: "claude-code",
      env,
      userHome,
      configDir: a,
      out: () => undefined,
    });
    expect(read(path.join(a, ".claude.json")).mcpServers.baoboo).toBeUndefined();
    expect(read(path.join(userHome, ".claude.json")).mcpServers.baoboo).toBeDefined();
  });
  it("the backups doctor reports cover every location Baoboo wrote", () => {
    const { home, userHome, env } = fixture();
    const a = tmp("connect-agent-a-");
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: a },
      userHome,
      hosts: ["claude-code"],
    });
    const files = backedUpFiles(userHome, { baobooHome: home, env: {} });
    expect(files).toContain(path.join(a, ".claude.json"));
    expect(files).toContain(path.join(userHome, ".claude.json"));
  });
});

describe("connected here / not connected here", () => {
  it("states: not connected, set up (read back, not started yet), connected (a host started the tools from it), unreadable = no verdict", () => {
    const { home, userHome, env } = fixture();
    const a = tmp("connect-agent-a-");
    const at = (cs: ReturnType<typeof hostConnections>, f: string) =>
      cs.find((c) => c.location.file === f)?.state;
    const fa = path.join(a, ".claude.json");
    const fd = path.join(userHome, ".claude.json");
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: a },
      userHome,
      hosts: ["claude-code"],
    });
    let cs = hostConnections({ baobooHome: home, env, home: userHome, apps: ["claude-code"] });
    expect(at(cs, fa)).toBe("set_up");
    expect(at(cs, fd)).toBe("not_connected");
    noteHostStart(
      home,
      { ...read(fa).mcpServers.baoboo.env, CLAUDE_CONFIG_DIR: a, CLAUDE_CODE_SESSION_ID: "s-1" },
      userHome,
    );
    cs = hostConnections({ baobooHome: home, env, home: userHome, apps: ["claude-code"] });
    expect(at(cs, fa)).toBe("connected");
    fs.writeFileSync(fd, "{broken");
    cs = hostConnections({ baobooHome: home, env, home: userHome, apps: ["claude-code"] });
    expect(at(cs, fd)).toBe("unknown");
    expect(connectionLines(cs).join("\n")).toMatch(/could not be read/);
  });
  it("inside a conversation: its own location decides, and an unconnected one gets the one command that connects it", () => {
    const { home, userHome, env } = fixture();
    registerTools({ home, env, userHome, hosts: ["claude-code"] });
    const b = tmp("connect-agent-b-");
    const sess = { ...env, CLAUDE_CONFIG_DIR: b, CLAUDE_CODE_SESSION_ID: "s-2", CLAUDECODE: "1" };
    const hint = sessionConnectHint(home, sess, undefined, userHome);
    expect(hint).toBe(
      `This Claude Code conversation uses ${path.join(b, ".claude.json")}, which is not connected to Baoboo. To connect it, run: baoboo connect claude-code --config-dir ${b}`,
    );
    registerTools({ home, env: sess, userHome, hosts: ["claude-code"] });
    const cs = hostConnections({
      baobooHome: home,
      env: sess,
      home: userHome,
      apps: ["claude-code"],
    });
    const mine = cs.find((c) => c.thisSession)!;
    expect(mine.state).toBe("set_up_not_in_this_session");
    expect(sessionConnectHint(home, sess, undefined, userHome)).toBeUndefined();
    noteHostStart(
      home,
      { ...sess, ...read(path.join(b, ".claude.json")).mcpServers.baoboo.env },
      userHome,
    );
    expect(
      hostConnections({ baobooHome: home, env: sess, home: userHome, apps: ["claude-code"] }).find(
        (c) => c.thisSession,
      )!.state,
    ).toBe("connected");
  });
  it("the tool process names its location: from the entry's BAOBOO_HOST_FILE, else (Claude Code) from its environment", () => {
    expect(seenFromToolEnv({ [HOST_FILE_ENV]: "/c/config.toml" }, "/h")).toEqual({
      key: "codex",
      file: "/c/config.toml",
    });
    expect(
      seenFromToolEnv(
        { CLAUDECODE: "1", CLAUDE_CONFIG_DIR: "/cc", CLAUDE_CODE_SESSION_ID: "s" },
        "/h",
      ),
    ).toEqual({
      key: "claudeCode",
      file: "/cc/.claude.json",
      session: "s",
    });
    expect(seenFromToolEnv({}, "/h")).toBeUndefined();
  });
  it("knownLocations: the environment's, the default, and the recorded ones, once each", () => {
    const { home, userHome, env } = fixture();
    const a = tmp("connect-agent-a-");
    registerTools({
      home,
      env: { ...env, CLAUDE_CONFIG_DIR: a },
      userHome,
      hosts: ["claude-code"],
    });
    const ls = knownLocations("claudeCode", { baobooHome: home, env, home: userHome }).map(
      (l) => l.file,
    );
    expect(ls).toEqual([path.join(userHome, ".claude.json"), path.join(a, ".claude.json")]);
    expect(defaultHostConfig("claudeCode", userHome).file).toBe(ls[0]);
  });
});

describe("a relocated host folder is protected like the default one", () => {
  it("relocatedHostStateFolders names CLAUDE_CONFIG_DIR (and its .claude.json), CODEX_HOME, GEMINI_CLI_HOME/.gemini, QWEN_HOME", () => {
    expect(
      relocatedHostStateFolders(
        { CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x", GEMINI_CLI_HOME: "/g", QWEN_HOME: "/q" },
        "/h",
      ).sort(),
    ).toEqual(["/c", "/c/.claude.json", "/g/.gemini", "/q", "/x"]);
    expect(relocatedHostStateFolders({}, "/h")).toEqual([]);
  });
  it("a confined run folder may not contain a relocated Claude Code folder; an Ask may not read it", () => {
    const id = (p: string) => p;
    expect(
      unsafeRunFolder({
        home: "/h",
        dataDir: "/h/.baoboo",
        runFolders: ["/srv"],
        real: id,
        relocated: ["/srv/cc"],
      }),
    ).toBe("/srv/cc");
    expect(
      unsafeRunFolder({
        home: "/h",
        dataDir: "/h/.baoboo",
        runFolders: ["/srv"],
        real: id,
        relocated: [],
      }),
    ).toBeUndefined();
    const denies = askReadDenies({
      home: "/h",
      project: "/w/p",
      dataDir: "/h/.baoboo",
      agentDir: "/h/.baoboo/a",
      list: () => [],
      relocated: ["/srv/cc"],
    });
    expect(denies).toContain("Read(//srv/cc/**)");
  });
});

describe("the command for a default location never writes to an alternate folder", () => {
  it("clears the host's relocation variable for a default location, names the folder for an alternate one", async () => {
    const { connectCommandFor } = await import("../src/commands/host-connections.js");
    const loc = (dir?: string) =>
      ({
        file: "/x/.claude.json",
        via: dir ? "env" : "default",
        variable: "CLAUDE_CONFIG_DIR",
        ...(dir ? { dir } : {}),
      }) as never;
    expect(connectCommandFor({ app: "claude-code", location: loc() })).toBe(
      "env -u CLAUDE_CONFIG_DIR baoboo connect claude-code",
    );
    expect(connectCommandFor({ app: "claude-code", location: loc("/srv/cc") })).toBe(
      "baoboo connect claude-code --config-dir /srv/cc",
    );
  });
});
