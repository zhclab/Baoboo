// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestReleaseKey } from "./release-test-key.js";
import { notOn } from "./platform-skip.js";

const SCRIPT = path.resolve(__dirname, "../packaging/install.sh");
const SH = fs.readFileSync(SCRIPT, "utf8");
const key = makeTestReleaseKey();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-profile-"));
const files = new Map<string, Buffer>();
let server: http.Server;
let origin = "";
const locked: string[] = [];

function publish(version: string): void {
  const dir = fs.mkdtempSync(path.join(root, "src-"));
  const p = path.join(dir, "package");
  fs.mkdirSync(path.join(p, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(p, "package.json"),
    JSON.stringify({ name: "baoboo-cli", version, bin: { baoboo: "bin/baoboo.mjs" } }),
  );
  fs.writeFileSync(
    path.join(p, "bin/baoboo.mjs"),
    `#!/usr/bin/env node
if (process.argv[2] === "--version") console.log("baoboo ${version} (commit test)");
else if (process.argv[2] === "status") {
  console.log("baoboo-readiness-v1 1 no_reply - -");
  process.exit(1);
} else process.exit(99);
`,
    { mode: 0o755 },
  );
  const name = `baoboo-cli-${version}.tgz`;
  execFileSync("tar", ["-czf", path.join(dir, name), "-C", dir, "package"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const tgz = fs.readFileSync(path.join(dir, name));
  const sha = crypto.createHash("sha256").update(tgz).digest("hex");
  for (const [n, b] of [
    [name, tgz],
    [`${name}.sha256`, Buffer.from(`${sha}  ${name}\n`)],
    ["latest.json", Buffer.from(JSON.stringify({ version, file: name, sha256: sha }))],
  ] as const) {
    files.set(n, b);
    files.set(`${n}.sig`, Buffer.from(key.sign(n, b)));
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const b = files.get(String(req.url).split("/").pop() ?? "");
    res.writeHead(b ? 200 : 404);
    res.end(b ?? "{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => {
  server.close();
  for (const d of locked) fs.chmodSync(d, 0o755);
  fs.rmSync(root, { recursive: true, force: true });
});

const BASE_PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;

function newTerminal(shell: "bash" | "dash", flags: "-lic" | "-ic" | "-lc", home: string): string {
  const r = spawnSync(`/usr/bin/${shell}`, [flags, "command -v baoboo"], {
    env: { HOME: home, PATH: "/usr/bin:/bin" },
    encoding: "utf8",
    timeout: 20_000,
  });
  return r.stdout.trim().split("\n").pop() ?? "";
}
function namedFiles(out: string): string[] {
  const said = /(?:end of|line to) the files? (~\/[\w./]+?)(?: and (~\/[\w./]+?))?, /.exec(out);
  expect(said, out).not.toBeNull();
  return [said?.[1], said?.[2]].filter((f): f is string => !!f).map((f) => f.slice(2));
}
const append = (home: string, file: string, line: string): void => {
  fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
  fs.appendFileSync(path.join(home, file), `\n${line}\n`);
};

const linux = !notOn(["win32", "darwin"], "uses a Linux bash and dash as the judge");
beforeAll(() => {
  if (!linux) return;
  expect(process.getuid?.(), "these cases need an ordinary user, not root").not.toBe(0);
  for (const shell of ["/usr/bin/bash", "/usr/bin/dash"])
    expect(fs.existsSync(shell), `${shell} is needed as the judge`).toBe(true);
});

function rootOwnedNode(): { home: string; env: Record<string, string>; rootNode: string } {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const rootNode = fs.mkdtempSync(path.join(root, "root-node-"));
  for (const d of ["bin", "lib/node_modules"])
    fs.mkdirSync(path.join(rootNode, d), { recursive: true });
  for (const d of ["bin", "lib/node_modules", "lib", "."]) {
    locked.unshift(path.join(rootNode, d));
    fs.chmodSync(path.join(rootNode, d), 0o555);
  }
  fs.writeFileSync(path.join(home, ".npmrc"), `prefix=${rootNode}\n`);
  fs.writeFileSync(path.join(home, "install.sh"), SH.replace("@@BAOBOO_RELEASE_KEYS@@", key.pub));
  fs.mkdirSync(path.join(home, "tmp"));
  const env = {
    PATH: BASE_PATH,
    HOME: home,
    SHELL: "/bin/bash",
    TMPDIR: path.join(home, "tmp"),
    BAOBOO_DL_BASE: `${origin}/dl`,
    BAOBOO_HOME: path.join(home, ".baoboo"),
    BAOBOO_RESTARTS_AFTER: "",
    BAOBOO_NO_UPDATE_CHECK: "1",
    npm_config_cache: path.join(home, "npm-cache"),
    npm_config_registry: `${origin}/registry/`,
  };
  expect(execFileSync("/bin/sh", ["-c", "npm prefix -g"], { env, encoding: "utf8" }).trim()).toBe(
    rootNode,
  );
  return { home, env, rootNode };
}
function install(env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn("/bin/sh", [path.join(env.HOME as string, "install.sh")], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => c.kill("SIGKILL"), 90_000);
    c.on("exit", (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
  });
}

describe.skipIf(!linux)("Node.js in a root-owned place: both runs, then a new terminal", () => {
  for (const followsFile of [true, false])
    it(`the person ${followsFile ? "does all the first message says" : "only types the two lines"}`, async () => {
      publish("1.0.0");
      const { home, env } = rootOwnedNode();
      const first = await install(env);
      expect(first.code, first.out).not.toBe(0);
      const config = /^ {2}(npm config set prefix .*)$/m.exec(first.out)?.[1] ?? "";
      const line = /^ {2}(export PATH=.*)$/m.exec(first.out)?.[1] ?? "";
      expect(line).toBe('export PATH="$HOME/.npm-global/bin:$PATH"');
      const named = namedFiles(first.out);
      expect(named).toEqual([".bashrc", ".profile"]);

      execFileSync("/bin/sh", ["-c", config], { env });
      if (followsFile) for (const f of named) append(home, f, line);
      const typed = { ...env, PATH: `${home}/.npm-global/bin:${env.PATH}` };
      const second = await install(typed);
      expect(second.code, second.out).toBe(0);
      const bin = `${home}/.npm-global/bin/baoboo`;
      if (followsFile) {
        expect(second.out).toContain("To remove Baoboo later, run:\n  baoboo uninstall\n");
        expect(second.out).not.toMatch(/find the|by name/);
      } else {
        expect(second.out).toContain("A new terminal may not find the baoboo command yet.");
        const again = /^ {2}(export PATH=.*)$/m.exec(second.out)?.[1] ?? "";
        for (const f of namedFiles(second.out)) append(home, f, again);
      }
      expect(newTerminal("bash", "-lic", home), second.out).toBe(bin);
      expect(newTerminal("bash", "-ic", home), second.out).toBe(bin);
    }, 240_000);
});

const piece = (from: string, to: string): string => {
  const a = SH.indexOf(from);
  const b = SH.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`install.sh has no ${from}`);
  return SH.slice(a, b);
};
const LAST_PART = [
  "set -eu; say() { printf '%s\\n' \"$*\"; }; render_install_next() { :; }; update_advice_shown() { :; }",
  piece("sq() {", "\n"),
  piece("shell_name() {", "\n"),
  piece("profile_files() {", "\ndie() {"),
  'ENTRY="$HOME/.npm-global/lib/node_modules/baoboo-cli/bin/baoboo.mjs"; BIN_DIR="$HOME/.npm-global/bin"; LEGACY=no; MIG_RC=0',
  SH.slice(SH.indexOf("# ---- done")),
].join("\n");

const LINE = 'export PATH="$HOME/.npm-global/bin:$PATH"';
const SOURCES = 'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi';
const KINDS: Record<string, string | null> = {
  absent: null,
  plain: "true",
  sources: SOURCES,
  commented: `# ${SOURCES}\n# ${LINE}`,
  line: LINE,
};

function homeWith(state: Record<string, string>): string {
  const home = fs.mkdtempSync(path.join(root, "state-"));
  const pkg = path.join(home, ".npm-global/lib/node_modules/baoboo-cli/bin");
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(path.join(home, ".npm-global/bin"));
  fs.writeFileSync(path.join(pkg, "baoboo.mjs"), "#!/bin/sh\n", { mode: 0o755 });
  fs.symlinkSync(path.join(pkg, "baoboo.mjs"), path.join(home, ".npm-global/bin/baoboo"));
  for (const [file, kind] of Object.entries(state)) {
    const text = KINDS[kind];
    if (text !== null && text !== undefined) append(home, file, text);
  }
  return home;
}
function lastPart(home: string, shell: string, typed: boolean, extraPath = ""): string {
  const r = spawnSync("/bin/sh", ["-c", LAST_PART], {
    env: {
      HOME: home,
      SHELL: shell,
      PATH: `${extraPath}${typed ? `${home}/.npm-global/bin:` : ""}/usr/bin:/bin`,
    },
    encoding: "utf8",
  });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}
function states(of: Record<string, string[]>): Record<string, string>[] {
  return Object.entries(of).reduce<Record<string, string>[]>(
    (all, [file, kinds]) => all.flatMap((s) => kinds.map((k) => ({ ...s, [file]: k }))),
    [{}],
  );
}
function holds(
  shell: "bash" | "dash",
  terminals: ("-lic" | "-ic" | "-lc")[],
  state: Record<string, string>,
  typed: boolean,
  extraPath = "",
): void {
  const home = homeWith(state);
  const out = lastPart(home, `/bin/${shell}`, typed, extraPath);
  const label = `${JSON.stringify(state)} typed=${typed}\n${out}`;
  if (/find the (new )?baoboo command yet/.test(out)) {
    const line = /^ {2}(export PATH=.*)$/m.exec(out)?.[1] ?? "";
    for (const f of namedFiles(out)) append(home, f, line);
  }
  for (const t of terminals)
    expect(newTerminal(shell, t, home), `${t} ${label}`).toBe(`${home}/.npm-global/bin/baoboo`);
}

describe.skipIf(!linux)("the rule: silent only when a new terminal finds baoboo", () => {
  const login = ["absent", "plain", "sources", "commented", "line"];
  it("bash on Linux: all mixes of the four startup files, a new window and a sign-in", () => {
    const all = states({
      ".bashrc": ["absent", "plain", "commented", "line"],
      ".bash_profile": login,
      ".bash_login": ["absent", "plain"],
      ".profile": login,
    });
    expect(all).toHaveLength(200);
    for (const s of all)
      for (const typed of [true, false]) holds("bash", ["-lic", "-ic"], s, typed);
  }, 600_000);

  it("bash on a Mac (a new Terminal window signs in)", () => {
    const uname = fs.mkdtempSync(path.join(root, "uname-"));
    fs.writeFileSync(path.join(uname, "uname"), "#!/bin/sh\necho Darwin\n", { mode: 0o755 });
    for (const s of states({
      ".bashrc": ["absent", "line"],
      ".bash_profile": login,
      ".profile": login,
    }))
      for (const typed of [true, false]) holds("bash", ["-lic"], s, typed, `${uname}:`);
  }, 600_000);

  it("sh (dash)", () => {
    for (const s of states({ ".profile": ["absent", "plain", "commented", "line"] }))
      for (const typed of [true, false]) holds("dash", ["-lc"], s, typed);
  }, 120_000);

  it.each([
    ["/bin/zsh", ".zshrc", LINE],
    ["/usr/bin/fish", ".config/fish/config.fish", "fish_add_path ~/.npm-global/bin"],
    ["/bin/csh", ".cshrc", 'setenv PATH "$HOME/.npm-global/bin:$PATH"'],
    ["/bin/tcsh", ".cshrc", "set path = (~/.npm-global/bin $path)"],
  ])("%s: names %s, and a line there is enough", (shell, file, line) => {
    const home = homeWith({});
    for (const typed of [true, false])
      expect(namedFiles(lastPart(home, shell, typed))).toEqual([file]);
    append(home, file, line);
    expect(lastPart(home, shell, true)).not.toMatch(/find the|by name/);
    expect(lastPart(home, shell, false)).toContain("Open a new Terminal window");
  });

  it("tcsh with a .tcshrc reads that one, not .cshrc", () => {
    const home = homeWith({ ".tcshrc": "plain" });
    expect(namedFiles(lastPart(home, "/bin/tcsh", true))).toEqual([".tcshrc"]);
  });
});
