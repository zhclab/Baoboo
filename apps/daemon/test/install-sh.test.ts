// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestReleaseKey } from "./release-test-key.js";
import { notOn } from "./platform-skip.js";

const SCRIPT = path.resolve(__dirname, "../packaging/install.sh");
const key = makeTestReleaseKey();
const root = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-sh-"));
const files = new Map<string, Buffer>();
let server: http.Server;
let base = "";
let origin = "";
let stall = false;
let registryHits = 0;
const sha = (b: Buffer): string => crypto.createHash("sha256").update(b).digest("hex");

function publish(
  version: string,
  o: {
    body?: string;
    pkg?: Record<string, unknown>;
    bundled?: boolean;
    listedOnly?: boolean;
  } = {},
): void {
  const dir = fs.mkdtempSync(path.join(root, `src-${version}-`));
  const p = path.join(dir, "package");
  fs.mkdirSync(path.join(p, "bin"), { recursive: true });
  const manifest: Record<string, unknown> = {
    name: "baoboo-cli",
    version,
    bin: { baoboo: "bin/baoboo.mjs" },
    scripts: { postinstall: `touch "${path.join(root, "script-ran")}"` },
    ...o.pkg,
  };
  if (o.bundled) {
    fs.mkdirSync(path.join(p, "node_modules/scratch-dep"), { recursive: true });
    fs.writeFileSync(
      path.join(p, "node_modules/scratch-dep/package.json"),
      JSON.stringify({ name: "scratch-dep", version: "1.0.0", main: "index.js" }),
    );
    fs.writeFileSync(path.join(p, "node_modules/scratch-dep/index.js"), "module.exports = 1;\n");
    manifest.dependencies = { "scratch-dep": "1.0.0" };
    manifest.bundleDependencies = ["scratch-dep"];
  }
  if (o.listedOnly) {
    manifest.dependencies = { "scratch-dep": "1.0.0" };
    manifest.bundleDependencies = ["scratch-dep"];
  }
  fs.writeFileSync(path.join(p, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(p, "bin/baoboo.mjs"),
    o.body ??
      `#!/usr/bin/env node
const args = JSON.stringify(process.argv.slice(2));
if (args === '["--version"]') {
  console.log("baoboo ${version} (commit test)");
} else if (args === ${JSON.stringify(JSON.stringify(["status", "--ready", "--expect", version, "--report"]))}) {
  console.log("baoboo-readiness-v1 1 no_reply - -");
  process.exit(1);
} else {
  process.exit(99);
}
`,
    { mode: 0o755 },
  );
  const name = `baoboo-cli-${version}.tgz`;
  execFileSync("tar", ["-czf", path.join(dir, name), "-C", dir, "package"], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const tgz = fs.readFileSync(path.join(dir, name));
  const latest = Buffer.from(JSON.stringify({ version, file: name, sha256: sha(tgz) }));
  files.clear();
  for (const [n, b] of [
    [name, tgz],
    [`${name}.sha256`, Buffer.from(`${sha(tgz)}  ${name}\n`)],
    ["latest.json", latest],
  ] as const) {
    files.set(n, b);
    files.set(`${n}.sig`, Buffer.from(key.sign(n, b)));
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (stall) return;
    if (String(req.url).startsWith("/registry/")) {
      registryHits++;
      res.writeHead(404);
      res.end("{}");
      return;
    }
    const b = files.get(String(req.url).split("/").pop() ?? "");
    res.writeHead(b ? 200 : 404);
    res.end(b ?? "");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  base = `${origin}/dl`;
});
afterAll(() => {
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

function machine(): { home: string; prefix: string; script: string } {
  const home = fs.mkdtempSync(path.join(root, "home-"));
  const prefix = path.join(home, "npm-global");
  const script = path.join(home, "install.sh");
  fs.writeFileSync(
    script,
    fs.readFileSync(SCRIPT, "utf8").replace("@@BAOBOO_RELEASE_KEYS@@", key.pub),
  );
  return { home, prefix, script };
}

function install(
  m: {
    home: string;
    prefix: string;
    script: string;
  },
  extra: Record<string, string> = {},
): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const c = spawn("/bin/sh", [m.script], {
      env: {
        PATH: process.env.PATH,
        HOME: m.home,
        BAOBOO_DL_BASE: base,
        BAOBOO_HOME: path.join(m.home, ".baoboo"),
        BAOBOO_RESTARTS_AFTER: "1",
        npm_config_prefix: m.prefix,
        npm_config_cache: path.join(m.home, "npm-cache"),
        BAOBOO_NO_UPDATE_CHECK: "1",
        npm_config_registry: `${origin}/registry/`,
        ...extra,
      },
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
const lib = (prefix: string): string => path.join(prefix, "lib/node_modules");
const runs = (prefix: string): string => {
  try {
    return execFileSync(path.join(prefix, "bin/baoboo"), ["--version"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "does not start";
  }
};
const leftovers = (prefix: string): string[] =>
  fs.readdirSync(lib(prefix)).filter((n) => n.startsWith(".baoboo-cli"));

describe.skipIf(notOn(["win32"], "install.sh is a POSIX shell script"))(
  "install.sh installs beside, checks, then switches",
  () => {
    it("a first install: the command works, no package script ran, nothing is left beside it", async () => {
      const m = machine();
      publish("1.0.0");
      const r = await install(m);
      expect(r.code, r.out).toBe(0);
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
      expect(fs.existsSync(path.join(root, "script-ran")), "a package script ran").toBe(false);
      expect(leftovers(m.prefix)).toEqual([]);
    }, 120_000);

    it("a command link into a package folder NESTED under Baoboo's install folder is not Baoboo's and is left alone", async () => {
      const m = machine();
      publish("1.0.0");
      const nested = path.join(lib(m.prefix), ".baoboo-cli-x", "evil", "bin");
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, "baoboo.mjs"), "// not ours\n");
      fs.mkdirSync(path.join(m.prefix, "bin"), { recursive: true });
      const theirs = path.join(nested, "baoboo.mjs");
      fs.symlinkSync(theirs, path.join(m.prefix, "bin/baoboo"));
      const r = await install(m);
      expect(r.code, r.out).toBe(0);
      expect(fs.readlinkSync(path.join(m.prefix, "bin/baoboo"))).toBe(theirs);
      expect(r.out).toContain("Left alone");
    }, 120_000);

    it("an update that does not start is never put in place: the old copy keeps working, and it says so", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", { body: '#!/usr/bin/env node\nimport "./missing.mjs";\n' });
      const r = await install(m);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain(
        "Baoboo couldn't verify the new copy's version. Copy a fresh install command and try again.",
      );
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
      expect(leftovers(m.prefix)).toEqual([]);
    }, 180_000);

    it("a package whose dependency is not inside it is refused before anything is installed", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", { pkg: { dependencies: { "left-pad": "1.3.0" } } });
      const r = await install(m);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("Baoboo couldn't read a complete, valid package from this download");
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
    }, 180_000);

    it("a good update with its dependency inside: switched, offline, the old copy gone, the command still the same link", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", { bundled: true });
      const r = await install(m);
      expect(r.code, r.out).toBe(0);
      expect(runs(m.prefix)).toBe("baoboo 2.0.0 (commit test)");
      expect(
        fs.existsSync(path.join(lib(m.prefix), "baoboo-cli/node_modules/scratch-dep/index.js")),
      ).toBe(true);
      expect(fs.readlinkSync(path.join(m.prefix, "bin/baoboo"))).toBe(
        "../lib/node_modules/baoboo-cli/bin/baoboo.mjs",
      );
      expect(leftovers(m.prefix)).toEqual([]);
      expect(fs.existsSync(path.join(root, "script-ran"))).toBe(false);
    }, 180_000);

    it("a dependency that is listed as bundled but whose files are not inside is refused", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", { listedOnly: true });
      const r = await install(m);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("Baoboo couldn't read a complete, valid package from this download");
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
    }, 180_000);

    it("the install never asks a registry for anything (a peer dependency would be fetched without --offline)", async () => {
      const m = machine();
      registryHits = 0;
      publish("1.0.0", { pkg: { peerDependencies: { "scratch-peer": "1.0.0" } } });
      await install(m);
      expect(registryHits, "npm went to a registry").toBe(0);
    }, 180_000);

    it("a new version that starts where it was unpacked but not from its place is taken out again; the old one keeps working", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", {
        body: `#!/usr/bin/env node\nif (!import.meta.url.includes(".baoboo-cli-new")) process.exit(1);\nconsole.log("baoboo 2.0.0 (commit test)");\n`,
      });
      const r = await install(m);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("the new copy couldn't start. Your previous copy is back at");
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
      expect(leftovers(m.prefix)).toEqual([]);
    }, 180_000);

    it("a download that never answers ends by itself, with the old version untouched", async () => {
      const m = machine();
      publish("1.0.0");
      stall = true;
      try {
        const t0 = Date.now();
        const r = await install(m, { BAOBOO_FETCH_MAX_SECONDS: "3" });
        expect(r.code).not.toBe(0);
        expect(Date.now() - t0).toBeLessThan(60_000);
      } finally {
        stall = false;
      }
    }, 120_000);

    it("4.2: a writable prefix whose package folder is not this user's is said before anything changes", async () => {
      const m = machine();
      fs.mkdirSync(lib(m.prefix), { recursive: true });
      fs.chmodSync(lib(m.prefix), 0o555);
      try {
        publish("1.0.0");
        const r = await install(m);
        expect(r.code).not.toBe(0);
        expect(r.out).toContain(
          `Baoboo can't install in the folder Node.js uses (${lib(m.prefix)})`,
        );
        expect(r.out).toContain('npm config set prefix "$HOME/.npm-global"');
      } finally {
        fs.chmodSync(lib(m.prefix), 0o755);
      }
    }, 120_000);

    it("another baoboo earlier on the PATH is not this copy: the next steps name the installed one by its full path", async () => {
      const m = machine();
      publish("1.0.0");
      const decoy = fs.mkdtempSync(path.join(root, "decoy-"));
      fs.writeFileSync(path.join(decoy, "baoboo"), "#!/bin/sh\necho decoy\n", { mode: 0o755 });
      const r = await install(m, {
        PATH: `${decoy}:${process.env.PATH}`,
        BAOBOO_RESTARTS_AFTER: "",
      });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("This Terminal can't find the new baoboo command yet");
      expect(r.out).toMatch(/Add this line to the file ~\/\.\S+, then open a new Terminal window/);
      expect(r.out).toContain(`'${path.join(m.prefix, "bin/baoboo")}' setup`);
    }, 120_000);

    it("the PATH line quotes a folder whose name holds an apostrophe, and the run line is on its own line", async () => {
      const m = machine();
      m.prefix = path.join(m.home, "o'brien-global");
      publish("1.0.0");
      const r = await install(m, { BAOBOO_RESTARTS_AFTER: "" });
      expect(r.code, r.out).toBe(0);
      const bin = path.join(m.prefix, "bin");
      expect(r.out).toContain(`export PATH='${bin.replace(/'/g, "'\\''")}':"$PATH"`);
      expect(r.out).toMatch(/^ {2}'.*baoboo' setup$/m);
    }, 120_000);

    it.each(["/bin/tcsh", "/bin/csh"])(
      "with %s the PATH line is one that shell reads",
      async (shell) => {
        const m = machine();
        m.prefix = path.join(m.home, "o'brien global");
        publish("1.0.0");
        const r = await install(m, { SHELL: shell, BAOBOO_RESTARTS_AFTER: "" });
        expect(r.code, r.out).toBe(0);
        const bin = path.join(m.prefix, "bin");
        const line = `setenv PATH '${bin.replace(/'/g, "'\\''")}':"$PATH"`;
        expect(r.out).toContain(line);
        expect(r.out).not.toContain("export PATH");
        if (fs.existsSync(shell)) {
          fs.writeFileSync(path.join(m.home, ".cshrc"), `${line}\n`);
          const found = execFileSync(shell, ["-c", "which baoboo"], {
            encoding: "utf8",
            env: { HOME: m.home, PATH: "/usr/bin:/bin" },
          }).trim();
          expect(found).toBe(path.join(bin, "baoboo"));
        }
      },
      120_000,
    );

    it("a shell whose syntax the installer does not know is told the folder, not a command", async () => {
      const m = machine();
      publish("1.0.0");
      const r = await install(m, { SHELL: "/usr/bin/nu", BAOBOO_RESTARTS_AFTER: "" });
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toContain("export PATH");
      expect(r.out).toContain(
        `Add this folder to your shell's PATH and open a new terminal:\n  ${path.join(m.prefix, "bin")}\n`,
      );
    }, 120_000);

    it.each([
      [
        "/bin/tcsh",
        'run these two lines:\n  npm config set prefix "$HOME/.npm-global"\n  setenv PATH "$HOME/.npm-global/bin:$PATH"\n',
      ],
      [
        "/bin/bash",
        'run these two lines:\n  npm config set prefix "$HOME/.npm-global"\n  export PATH="$HOME/.npm-global/bin:$PATH"\n',
      ],
      [
        "/usr/bin/nu",
        'run this line:\n  npm config set prefix "$HOME/.npm-global"\nand add the folder .npm-global/bin in your home folder to your shell\'s PATH.\n',
      ],
    ])(
      "a folder that is not this user's, with %s: the way out is in that shell's words",
      async (shell, wayOut) => {
        const m = machine();
        fs.mkdirSync(lib(m.prefix), { recursive: true });
        fs.chmodSync(lib(m.prefix), 0o555);
        try {
          publish("1.0.0");
          const r = await install(m, { SHELL: shell });
          expect(r.code).not.toBe(0);
          expect(r.out).toContain(wayOut);
          expect(r.out).toContain("Then run the install command again.");
        } finally {
          fs.chmodSync(lib(m.prefix), 0o755);
        }
      },
      120_000,
    );
  },
);
