// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { newDataVersion, writeDataVersion } from "../src/core/migrate/data-version.js";
import { versionInfo } from "../src/version.js";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  RealHomeWriteError,
  checkWritable,
  evaluateWrite,
  hostGuardActive,
  hostCliMutates,
  hostGuardConfig,
  installHostGuard,
  MEASURING_FORKS_FOLDER,
  sanitizeChildEnv,
} from "../src/core/host-guard.js";
import { ASK_FORKS_FOLDER } from "../src/tasks/host-facts.js";
import { ConfigStore } from "../src/core/config.js";
import { makeTempDir } from "../src/core/host-paths.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const realHome = process.env.BAOBOO_TEST_REAL_HOME!;
const realTmp = process.env.BAOBOO_TEST_REAL_TMP!;

describe("the guard is on in every test worker", () => {
  it("is installed, with the run's folders as the only roots in the real temp folder", () => {
    expect(hostGuardActive()).toBe(true);
    const cfg = hostGuardConfig()!;
    expect(cfg.roots).toContain(fs.realpathSync(process.env.BAOBOO_TEST_RUN_ROOT!));
    expect(cfg.protectedHomes).toContain(fs.realpathSync(os.userInfo().homedir));
    expect(cfg.protectedTmps).toContain(fs.realpathSync(realTmp));
  });
  it("HOME and TMPDIR of the worker are decoys inside the run folder", () => {
    const run = fs.realpathSync(process.env.BAOBOO_TEST_RUN_ROOT!);
    expect(fs.realpathSync(os.homedir()).startsWith(run)).toBe(true);
    expect(fs.realpathSync(os.tmpdir()).startsWith(run)).toBe(true);
    expect(os.homedir()).not.toBe(realHome);
  });
  it("installing again cannot widen it", () => {
    const before = JSON.stringify(hostGuardConfig());
    installHostGuard({ roots: [os.userInfo().homedir], protectedHomes: [], protectedTmps: [] });
    expect(JSON.stringify(hostGuardConfig())).toBe(before);
  });
});

describe("what it refuses (asked, never written)", () => {
  const files = [".claude.json", ".codex/config.toml", ".codex/auth.json", ".baoboo/config.yaml"];
  it.each(files)("a write to ~/%s of the real home throws, with the path", (f) => {
    const target = path.join(realHome, f);
    for (const op of ["fs.writeFileSync", "fs.renameSync", "fs.rmSync"]) {
      let err: unknown;
      try {
        checkWritable(op, target);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(RealHomeWriteError);
      expect((err as RealHomeWriteError).message).toContain(target);
      expect((err as Error).stack).toContain("host-guard.test.ts");
    }
  });
  it("the account's home counts even when $HOME says otherwise", () => {
    expect(() =>
      checkWritable(
        "x",
        path.join(os.userInfo().homedir, "Library", "Application Support", "Baoboo", "x"),
      ),
    ).toThrow(RealHomeWriteError);
  });
  it("a path in the real temp folder outside the run's folders throws", () => {
    expect(() => checkWritable("x", path.join(realTmp, "baoboo-someone-elses"))).toThrow(
      RealHomeWriteError,
    );
  });
  it("the folders of the run, the decoy home and the repository are fine", () => {
    expect(() => checkWritable("x", path.join(os.homedir(), ".claude.json"))).not.toThrow();
    expect(() => checkWritable("x", path.join(os.tmpdir(), "a", "b"))).not.toThrow();
    expect(() => checkWritable("x", path.join(here, "..", "src", "x.ts"))).not.toThrow();
    expect(() => checkWritable("x", "/dev/null")).not.toThrow();
  });
  it("a symlink inside the decoy home that leads to the real home does not get around it", () => {
    const d = makeTempDir("baoboo-guard-link-");
    const link = path.join(d, "to-real-home");
    fs.symlinkSync(realHome, link);
    expect(() => checkWritable("x", path.join(link, ".claude.json"))).toThrow(RealHomeWriteError);
    expect(() =>
      fs.writeFileSync(path.join(link, "baoboo-guard-probe-never-written"), "x"),
    ).toThrow(RealHomeWriteError);
    fs.rmSync(d, { recursive: true });
  });
  it("the patched file system API throws for the real temp folder (probe is never created)", () => {
    const probe = path.join(realTmp, `baoboo-guard-probe-${process.pid}-${Date.now()}`);
    expect(() => fs.writeFileSync(probe, "x")).toThrow(RealHomeWriteError);
    expect(() => fs.mkdirSync(probe)).toThrow(RealHomeWriteError);
    expect(() => fs.openSync(probe, "w")).toThrow(RealHomeWriteError);
    expect(() => fs.createWriteStream(probe)).toThrow(RealHomeWriteError);
    expect(() => fs.renameSync(path.join(os.tmpdir(), "nope"), probe)).toThrow(RealHomeWriteError);
    expect(fs.existsSync(probe)).toBe(false);
  });
  it("the promise API too", async () => {
    const probe = path.join(realTmp, `baoboo-guard-probe-p-${process.pid}-${Date.now()}`);
    await expect(fs.promises.writeFile(probe, "x")).rejects.toBeInstanceOf(RealHomeWriteError);
    await expect(fs.promises.mkdir(probe)).rejects.toBeInstanceOf(RealHomeWriteError);
    expect(fs.existsSync(probe)).toBe(false);
  });
  it("reading is not a write", () => {
    expect(() => fs.openSync(path.join(realTmp, "baoboo-guard-probe-read"), "r")).toThrow(/ENOENT/);
    expect(() => fs.readFileSync(path.join(realHome, "baoboo-guard-probe-read"))).toThrow(/ENOENT/);
  });
  it("login services and the keychain cannot be started by a test", () => {
    for (const tool of ["launchctl", "systemctl", "security"])
      expect(() => spawnSync(tool, ["list"])).toThrow(RealHomeWriteError);
  });
});

describe("the AI apps' own command lines cannot change the owner's configuration", () => {
  it("`claude mcp add`, `codex login` and the like cannot be started, whatever the env says", () => {
    const cases: Array<[string, string[]]> = [
      ["claude", ["mcp", "add", "baoboo", "--", "node", "x"]],
      ["claude", ["--debug", "mcp", "remove", "baoboo"]],
      ["claude", ["mcp", "add-json", "baoboo", "{}"]],
      ["codex", ["login"]],
      ["agy", ["mcp", "add", "baoboo"]],
    ];
    for (const [bin, args] of cases) {
      expect(() => spawnSync(bin, args)).toThrow(RealHomeWriteError);
      expect(() =>
        spawnSync(bin, args, { env: { HOME: realHome, PATH: process.env.PATH } }),
      ).toThrow(RealHomeWriteError);
      expect(() => execFileSync(`/usr/local/bin/${bin}`, args)).toThrow(RealHomeWriteError);
    }
    expect(() => execSync("claude mcp add baoboo -- node x")).toThrow(RealHomeWriteError);
  });
  it("reading commands are left alone", () => {
    expect(hostCliMutates(["--version"])).toBe(false);
    expect(hostCliMutates(["mcp", "list"])).toBe(false);
    expect(hostCliMutates(["-p", "hello", "--mcp-config=/x"])).toBe(false);
    expect(hostCliMutates(["mcp", "add", "x"])).toBe(true);
    expect(hostCliMutates(["login"])).toBe(true);
  });
  it("a fake inside the run's folders may be called with these arguments", () => {
    const dir = makeTempDir("baoboo-scratch-");
    const fake = path.join(dir, "claude");
    fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    expect(spawnSync(fake, ["mcp", "add", "x"]).status).toBe(0);
    fs.rmSync(dir, { recursive: true });
  });
});

describe("pure evaluation", () => {
  const cfg = { roots: ["/r/run"], protectedHomes: ["/r/home"], protectedTmps: ["/r/tmp"] };
  it("decides by real path and boundary, not by prefix", () => {
    expect(() => evaluateWrite(cfg, "w", "/r/home/.claude.json")).toThrow(RealHomeWriteError);
    expect(() => evaluateWrite(cfg, "w", "/r/home/../home/x")).toThrow(RealHomeWriteError);
    expect(() => evaluateWrite(cfg, "w", "/r/tmp/x")).toThrow(RealHomeWriteError);
    expect(() => evaluateWrite(cfg, "w", "/r/homework/x")).not.toThrow();
    expect(() => evaluateWrite(cfg, "w", "/elsewhere/x")).not.toThrow();
    expect(() =>
      evaluateWrite({ ...cfg, roots: ["/r/tmp/run"] }, "w", "/r/tmp/run/x"),
    ).not.toThrow();
    expect(() => evaluateWrite({ ...cfg, roots: ["/r/tmp/run"] }, "w", "/r/tmp/runner/x")).toThrow(
      RealHomeWriteError,
    );
  });

  it("with a test login admitted, only its projects/baoboo-ask-forks folder is writable; without one, nothing of it", () => {
    const m = { ...cfg, measuring: { dir: "/r/home/.claude-m" } };
    const forks = "/r/home/.claude-m/projects/baoboo-ask-forks";
    expect(MEASURING_FORKS_FOLDER).toBe(ASK_FORKS_FOLDER);
    expect(() => evaluateWrite(m, "mkdir", forks)).not.toThrow();
    expect(() => evaluateWrite(m, "w", `${forks}/.f.1.tmp`)).not.toThrow();
    expect(() => evaluateWrite(m, "rename", `${forks}/f.jsonl`, true)).not.toThrow();
    for (const p of [
      "/r/home/.claude-m/projects/-r-proj/f.jsonl",
      "/r/home/.claude-m/projects/baoboo-ask-forks-x/f.jsonl",
      "/r/home/.claude-m/projects/baoboo-ask-forks/../-r-proj/f.jsonl",
      "/r/home/.claude-m/.claude.json",
      "/r/home/.claude-m/projects",
      "/r/home/.claude/projects/baoboo-ask-forks/f.jsonl",
    ])
      expect(() => evaluateWrite(m, "w", p), p).toThrow(RealHomeWriteError);
    expect(() => evaluateWrite(cfg, "w", `${forks}/f.jsonl`)).toThrow(RealHomeWriteError);
  });
});

describe("F-01 regression: a CLI started with only BAOBOO_HOME changed", () => {
  const AGENT = {
    handle: "11112222",
    actor_id: "01a",
    device_id: "d1",
    driver: "claude-code" as const,
    wake: ["channel" as const, "headless" as const],
    file_roots: [] as string[],
  };
  const run = (extra: (fakeHome: string, base: string) => Record<string, string>) => {
    const base = makeTempDir("host-guard-");
    const fakeHome = path.join(base, "owners-home");
    const bh = path.join(base, "bh");
    fs.mkdirSync(fakeHome);
    new ConfigStore(bh).upsertAgent(AGENT, "https://api.heybaoboo.com");
    const migrated = newDataVersion({ from: "none", myVersion: versionInfo().version });
    writeDataVersion(bh, { ...migrated, state: "complete" });
    const r = spawnSync(
      process.execPath,
      [
        path.join(here, "..", "bin", "baoboo.mjs"),
        "connect",
        "claude-code",
        "--agent",
        AGENT.handle,
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: fakeHome,
          BAOBOO_HOME: bh,
          ...extra(fakeHome, base),
        },
        cwd: path.join(here, ".."),
        encoding: "utf8",
      },
    );
    const written = fs.existsSync(path.join(fakeHome, ".claude.json"));
    fs.rmSync(base, { recursive: true });
    return { r, written, base };
  };
  it("nothing the command starts outlives it: the removed test folder stays removed", async () => {
    const { r, base } = run(() => ({}));
    expect(r.status).toBe(0);
    await new Promise((res) => setTimeout(res, 4_000));
    expect(fs.existsSync(base)).toBe(false);
  });
  it("without the guard the entry lands in the home it was given (the scenario is real)", () => {
    const { r, written } = run(() => ({}));
    expect(r.status).toBe(0);
    expect(written).toBe(true);
  });
  it("with the guard on and that home protected, nothing is written and the error names the path", () => {
    const { r, written } = run((fakeHome, base) => ({
      BAOBOO_TEST: "1",
      BAOBOO_TEST_ROOTS: path.join(base, "bh"),
      BAOBOO_TEST_REAL_HOME: fakeHome,
      BAOBOO_TEST_REAL_TMP: path.join(base, "no-tmp"),
    }));
    expect(written).toBe(false);
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toMatch(/[Tt]est guard: fs\.\w+ of .*owners-home/);
  });
});

describe("end to end in a child process that is told to be a test (BAOBOO_TEST=1)", () => {
  it("a child started with node is guarded, writes inside its roots work, writes to its 'real home' and temp root throw", () => {
    const base = makeTempDir("baoboo-guard-child-");
    const roots = path.join(base, "roots");
    const fakeRealHome = path.join(base, "realhome");
    const fakeRealTmp = path.join(base, "realtmp");
    for (const d of [roots, fakeRealHome, fakeRealTmp]) fs.mkdirSync(d);
    fs.symlinkSync(fakeRealHome, path.join(roots, "escape"));
    const script = path.join(base, "child.mjs");
    const guardFile = path.join(here, "..", "src", "core", "host-guard.ts");
    fs.writeFileSync(
      script,
      `
      import fs from "node:fs";
      import path from "node:path";
      import { spawnSync } from "node:child_process";
      import { installHostGuardFromEnv, RealHomeWriteError } from ${JSON.stringify(guardFile)};
      installHostGuardFromEnv(process.env);
      const out = {};
      const attempt = (k, f) => { try { f(); out[k] = "ok"; } catch (e) { out[k] = e instanceof RealHomeWriteError ? "BLOCKED" : String(e.code || e.message); } };
      attempt("inside-roots", () => fs.writeFileSync(path.join(${JSON.stringify(roots)}, "a.txt"), "x"));
      attempt("real-home-file", () => fs.writeFileSync(path.join(${JSON.stringify(fakeRealHome)}, ".claude.json"), "x"));
      attempt("real-home-mkdir", () => fs.mkdirSync(path.join(${JSON.stringify(fakeRealHome)}, "d", "e"), { recursive: true }));
      attempt("real-home-rm", () => fs.rmSync(path.join(${JSON.stringify(fakeRealHome)}, "x"), { force: true }));
      attempt("real-home-rename", () => fs.renameSync(path.join(${JSON.stringify(roots)}, "a.txt"), path.join(${JSON.stringify(fakeRealHome)}, "b")));
      attempt("real-home-via-symlink", () => fs.writeFileSync(path.join(${JSON.stringify(roots)}, "escape", "c"), "x"));
      attempt("real-tmp", () => fs.writeFileSync(path.join(${JSON.stringify(fakeRealTmp)}, "t"), "x"));
      attempt("launchctl", () => spawnSync("launchctl", ["list"]));
      attempt("read-real-home", () => fs.readdirSync(${JSON.stringify(fakeRealHome)}));
      await fs.promises.writeFile(path.join(${JSON.stringify(fakeRealHome)}, "p"), "x").then(() => (out["promise"] = "ok"), (e) => (out["promise"] = e instanceof RealHomeWriteError ? "BLOCKED" : String(e)));
      out.files = fs.readdirSync(${JSON.stringify(fakeRealHome)});
      console.log(JSON.stringify(out));
      `,
    );
    const env = {
      PATH: process.env.PATH ?? "",
      BAOBOO_TEST: "1",
      BAOBOO_TEST_ROOTS: roots,
      BAOBOO_TEST_REAL_HOME: fakeRealHome,
      BAOBOO_TEST_REAL_TMP: fakeRealTmp,
      TMPDIR: roots,
    };
    const r = spawnSync(process.execPath, ["--import", "tsx", script], {
      env,
      cwd: path.join(here, ".."),
      encoding: "utf8",
    });
    expect(r.stderr).toBe("");
    const out = JSON.parse(r.stdout.trim().split("\n").pop()!) as Record<string, unknown>;
    expect(out).toEqual({
      "inside-roots": "ok",
      "real-home-file": "BLOCKED",
      "real-home-mkdir": "BLOCKED",
      "real-home-rm": "BLOCKED",
      "real-home-rename": "BLOCKED",
      "real-home-via-symlink": "BLOCKED",
      "real-tmp": "BLOCKED",
      launchctl: "BLOCKED",
      "read-real-home": "ok",
      promise: "BLOCKED",
      files: [],
    });
    fs.rmSync(base, { recursive: true });
  });
  it("the flag does nothing in a release build", () => {
    const src = fs.readFileSync(path.join(here, "..", "src", "core", "host-guard.ts"), "utf8");
    expect(src).toMatch(/testOnlyEnv\(env, "BAOBOO_TEST"(, release)?\)/);
    expect(src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "")).not.toMatch(/NODE_ENV/);
  });
});

describe("children never see the real environment (H-01, H-02)", () => {
  const run = (cmd: string, args: string[], env?: NodeJS.ProcessEnv) =>
    spawnSync(cmd, args, { env, encoding: "utf8" }).stdout.trim();
  const decoyHome = os.homedir();

  it("a child shell prints the decoy HOME, with no env option, with an env that has no HOME, and with the real home named", () => {
    expect(decoyHome).not.toBe(realHome);
    expect(run("sh", ["-c", "echo $HOME"])).toBe(decoyHome);
    expect(run("sh", ["-c", "echo $HOME"], { PATH: "/usr/bin:/bin" })).toBe(decoyHome);
    expect(run("sh", ["-c", "echo $HOME"], { PATH: "/usr/bin:/bin", HOME: realHome })).toBe(
      decoyHome,
    );
    expect(run("sh", ["-c", "echo $USERPROFILE $TMPDIR"], {})).toBe(`${decoyHome} ${os.tmpdir()}`);
  });
  it("folder variables that point into the real home are dropped or replaced, others kept", () => {
    const env = {
      PATH: "/usr/bin:/bin",
      CODEX_HOME: path.join(realHome, ".codex"),
      XDG_CONFIG_HOME: path.join(realHome, ".config"),
      CLAUDE_CONFIG_DIR: path.join(realHome, ".claude"),
      BAOBOO_HOME: path.join(realHome, ".baoboo"),
      TMPDIR: realTmp,
    };
    const out = run(
      "sh",
      [
        "-c",
        'echo "${CODEX_HOME-unset}|${XDG_CONFIG_HOME-unset}|${CLAUDE_CONFIG_DIR-unset}|${BAOBOO_HOME-unset}|$TMPDIR"',
      ],
      env,
    );
    expect(out).toBe(`unset|unset|unset|unset|${os.tmpdir()}`);
    const own = makeTempDir("baoboo-env-");
    expect(
      run("sh", ["-c", "echo $BAOBOO_HOME"], { PATH: "/usr/bin:/bin", BAOBOO_HOME: own }),
    ).toBe(own);
    fs.rmSync(own, { recursive: true });
  });
  it("the same through exec, execFile and the boundary's own spawn helper", async () => {
    const cp = await import("node:child_process");
    expect(cp.execSync("echo $HOME", { encoding: "utf8" }).trim()).toBe(decoyHome);
    expect(cp.execFileSync("sh", ["-c", "echo $HOME"], { encoding: "utf8", env: {} }).trim()).toBe(
      decoyHome,
    );
    const { execFileSync } = await import("../src/core/host-spawn.js");
    expect(execFileSync("sh", ["-c", "echo $HOME"], { encoding: "utf8" }).trim()).toBe(decoyHome);
    expect(
      execFileSync("sh", ["-c", "echo $HOME"], {
        encoding: "utf8",
        env: { HOME: realHome },
      }).trim(),
    ).toBe(decoyHome);
  });
  it("the state folder and the test flags travel to children", () => {
    expect(run("sh", ["-c", "echo $BAOBOO_TEST_STATE_DIR"], {})).toBe(
      process.env.BAOBOO_TEST_STATE_DIR,
    );
    expect(
      run(process.execPath, ["-e", "console.log(process.env.BAOBOO_TEST)"], { PATH: "" }),
    ).toBe("1");
  });
  it("npm and the other global tools are refused unless a fake inside the run's folders", () => {
    expect(() => spawnSync("npm", ["--version"])).toThrow(RealHomeWriteError);
    const d = makeTempDir("baoboo-fake-");
    fs.writeFileSync(path.join(d, "npm"), "#!/bin/sh\necho fake\n", { mode: 0o755 });
    expect(run("npm", [], { PATH: `${d}:/usr/bin:/bin` })).toBe("fake");
    expect(run(path.join(d, "npm"), [])).toBe("fake");
    fs.rmSync(d, { recursive: true });
  });
  it("the sanitiser, as a pure function", () => {
    const cfg = {
      roots: ["/r/run"],
      protectedHomes: ["/r/home"],
      protectedTmps: ["/r/tmp"],
      decoyEnv: { HOME: "/r/run/h", TMPDIR: "/r/run/t" },
    };
    expect(
      sanitizeChildEnv(cfg, { HOME: "/r/home", XDG_DATA_HOME: "/r/home/x", FOO: "1" }, {}),
    ).toEqual({ HOME: "/r/run/h", TMPDIR: "/r/run/t", FOO: "1", BAOBOO_TEST: "1" });
    expect(
      sanitizeChildEnv(cfg, { HOME: "/r/home" }, {}, { baobooCli: false, nodeChild: true }),
    ).toMatchObject({
      BAOBOO_TEST: "1",
      VITEST: "1",
    });
    expect(sanitizeChildEnv(cfg, { HOME: "/r/run/other" }, {}).HOME).toBe("/r/run/other");
    expect(sanitizeChildEnv(cfg, undefined, { HOME: "/r/home", A: "b" })).toEqual({
      HOME: "/r/run/h",
      TMPDIR: "/r/run/t",
      A: "b",
      BAOBOO_TEST: "1",
    });
  });
  it("the native approval helper's key folder is checked before the helper starts (the helper's own writes are invisible to the guard)", async () => {
    const { helperApprovalChannel } = await import("../src/session-bind/grants-approve.js");
    const ch = helperApprovalChannel({
      platform: "darwin",
      helper: "/nonexistent/helper",
      spawnHelper: () => {
        throw new Error("must not be reached");
      },
    })!;
    await expect(
      ch.request({
        v: 2,
        op: "approve",
        nonce: "n",
        key_dir: path.join(realHome, ".baoboo", "agents", "x"),
        prev: null,
        next_doc: "{}",
        hints: {},
        timeout_s: 1,
      } as never),
    ).rejects.toBeInstanceOf(RealHomeWriteError);
  });
});

describe("every write API is covered", () => {
  const probe = path.join(realTmp, `baoboo-guard-probe-cov-${process.pid}`);
  const src = makeTempDir("baoboo-cov-");
  const file = path.join(src, "f");
  fs.writeFileSync(file, "x");
  const cases: Record<string, () => unknown> = {
    "open w": () => fs.openSync(probe, "w"),
    "open flags number": () => fs.openSync(probe, fs.constants.O_WRONLY | fs.constants.O_CREAT),
    "open a+": () => fs.openSync(probe, "a+"),
    createWriteStream: () => fs.createWriteStream(probe),
    "createWriteStream r+": () => fs.createWriteStream(probe, { flags: "r+" }),
    copyFile: () => fs.copyFileSync(file, probe),
    cp: () => fs.cpSync(file, probe),
    rm: () => fs.rmSync(probe),
    rename: () => fs.renameSync(file, probe),
    "rename from": () => fs.renameSync(probe, path.join(src, "g")),
    symlink: () => fs.symlinkSync(file, probe),
    link: () => fs.linkSync(file, probe),
    mkdtemp: () => fs.mkdtempSync(probe + "-"),
    truncate: () => fs.truncateSync(probe),
    utimes: () => fs.utimesSync(probe, 1, 1),
    chmod: () => fs.chmodSync(probe, 0o600),
    chown: () => fs.chownSync(probe, 1, 1),
    appendFile: () => fs.appendFileSync(probe, "x"),
    unlink: () => fs.unlinkSync(probe),
    rmdir: () => fs.rmdirSync(probe),
    mkdir: () => fs.mkdirSync(probe),
  };
  it.each(Object.keys(cases))("%s throws and creates nothing", (k) => {
    expect(cases[k]).toThrow(RealHomeWriteError);
    expect(fs.existsSync(probe)).toBe(false);
  });
  const pcases: Record<string, () => Promise<unknown>> = {
    "promises.open options object": () => fs.promises.open(probe, { flags: "w" } as never),
    "promises.open w": () => fs.promises.open(probe, "w"),
    "promises.copyFile": () => fs.promises.copyFile(file, probe),
    "promises.cp": () => fs.promises.cp(file, probe),
    "promises.rm": () => fs.promises.rm(probe),
    "promises.rename": () => fs.promises.rename(file, probe),
    "promises.symlink": () => fs.promises.symlink(file, probe),
    "promises.link": () => fs.promises.link(file, probe),
    "promises.mkdtemp": () => fs.promises.mkdtemp(probe + "-"),
    "promises.truncate": () => fs.promises.truncate(probe),
    "promises.utimes": () => fs.promises.utimes(probe, 1, 1),
    "promises.chmod": () => fs.promises.chmod(probe, 0o600),
  };
  it.each(Object.keys(pcases))("%s rejects and creates nothing", async (k) => {
    await expect(pcases[k]!()).rejects.toBeInstanceOf(RealHomeWriteError);
    expect(fs.existsSync(probe)).toBe(false);
  });
  it("opening for read is allowed", () => {
    return expect(fs.promises.open(file, "r").then((h) => h.close())).resolves.toBeUndefined();
  });
});

describe("the pre-fix incident, reintroduced behind a test-only seam, is stopped by the guard", () => {
  const script = (fakeHome: string, bh: string) => `
    import { createHostContext, setHostContext } from ${JSON.stringify(path.join(here, "..", "src", "core", "host-paths.ts"))};
    import { registerTools } from ${JSON.stringify(path.join(here, "..", "src", "commands", "tools.ts"))};
    setHostContext(createHostContext({ env: { HOME: ${JSON.stringify(fakeHome)} } })); // os.homedir() of the old code
    try {
      const r = registerTools({ home: ${JSON.stringify(bh)}, agent: "11112222", env: { PATH: "/usr/bin" }, hosts: ["claude-code"] });
      console.log(JSON.stringify(r));
    } catch (e) { console.log("THROWN " + e.name); }
  `;
  const go = (guarded: boolean) => {
    const base = makeTempDir("baoboo-prefix-");
    const fakeHome = path.join(base, "owners-home");
    const bh = path.join(base, "bh");
    fs.mkdirSync(fakeHome);
    new ConfigStore(bh).upsertAgent(
      {
        handle: "11112222",
        actor_id: "01a",
        device_id: "d1",
        driver: "claude-code",
        wake: ["channel", "headless"],
        file_roots: [],
      },
      "https://api.heybaoboo.com",
    );
    const f = path.join(base, "s.mjs");
    fs.writeFileSync(
      f,
      `${guarded ? `import { installHostGuardFromEnv } from ${JSON.stringify(path.join(here, "..", "src", "core", "host-guard.ts"))}; installHostGuardFromEnv(process.env);` : ""}\n${script(fakeHome, bh)}`,
    );
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "", HOME: fakeHome };
    if (guarded)
      Object.assign(env, {
        BAOBOO_TEST: "1",
        BAOBOO_TEST_ROOTS: bh,
        BAOBOO_TEST_REAL_HOME: fakeHome,
        BAOBOO_TEST_REAL_TMP: path.join(base, "none"),
      });
    const r = spawnSync(process.execPath, ["--import", "tsx", f], {
      env,
      cwd: path.join(here, ".."),
      encoding: "utf8",
    });
    const written = fs.existsSync(path.join(fakeHome, ".claude.json"));
    fs.rmSync(base, { recursive: true });
    return { out: r.stdout, written };
  };
  it("without the guard the entry is written into the home the old code fell back to", () => {
    const r = go(false);
    expect(r.written).toBe(true);
  });
  it("with the guard the same call is reported as failed by the guard and nothing is written", () => {
    const r = go(true);
    expect(r.written).toBe(false);
    expect(r.out).toMatch(/test guard: fs\.\w+ of .*owners-home/);
  });
});
