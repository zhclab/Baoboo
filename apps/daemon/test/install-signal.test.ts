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
const root = fs.mkdtempSync(path.join(os.tmpdir(), "install-sh-"));
const files = new Map<string, Buffer>();
let server: http.Server;
let base = "";
let origin = "";
const stall = false;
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
    fs.mkdirSync(path.join(p, "node_modules/bundled-dep"), { recursive: true });
    fs.writeFileSync(
      path.join(p, "node_modules/bundled-dep/package.json"),
      JSON.stringify({ name: "bundled-dep", version: "1.0.0", main: "index.js" }),
    );
    fs.writeFileSync(path.join(p, "node_modules/bundled-dep/index.js"), "module.exports = 1;\n");
    manifest.dependencies = { "bundled-dep": "1.0.0" };
    manifest.bundleDependencies = ["bundled-dep"];
  }
  if (o.listedOnly) {
    manifest.dependencies = { "bundled-dep": "1.0.0" };
    manifest.bundleDependencies = ["bundled-dep"];
  }
  fs.writeFileSync(path.join(p, "package.json"), JSON.stringify(manifest));
  fs.writeFileSync(
    path.join(p, "bin/baoboo.mjs"),
    o.body ?? `#!/usr/bin/env node\nconsole.log("baoboo ${version} (commit test)");\n`,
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

function signalAtSwitch(m: { home: string }, when: "after" | "before"): Record<string, string> {
  const dir = path.join(m.home, "shim");
  fs.mkdirSync(dir, { recursive: true });
  const move =
    when === "after" ? '/bin/mv "$@" && kill -TERM "$PPID"; exit 0' : 'kill -TERM "$PPID"; exit 0';
  fs.writeFileSync(
    path.join(dir, "mv"),
    `#!/bin/sh\ncase "$1|$2" in */baoboo-cli\\|*/.baoboo-cli-old.*) touch "${dir}/sent"; ${move} ;; esac\nexec /bin/mv "$@"\n`,
    { mode: 0o755 },
  );
  return { PATH: `${dir}:${process.env.PATH}` };
}

describe.skipIf(notOn(["win32"], "install.sh is a POSIX shell script"))(
  "op-032 R2: a stopped update puts the earlier copy back",
  () => {
    for (const when of ["after", "before"] as const) {
      it(`TERM ${when} the earlier copy steps aside: it is back and starts, no record is left, the next run updates`, async () => {
        const m = machine();
        publish("1.0.0");
        expect((await install(m)).code).toBe(0);
        publish("2.0.0");
        const r = await install(m, signalAtSwitch(m, when));
        expect(fs.existsSync(path.join(m.home, "shim/sent"))).toBe(true);
        expect(r.code).toBe(143);
        expect(r.out).toContain("Your previous copy is back at");
        expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
        expect(leftovers(m.prefix)).toEqual([]);
        expect(fs.existsSync(path.join(lib(m.prefix), ".baoboo-swap"))).toBe(false);
        expect((await install(m)).code).toBe(0);
        expect(runs(m.prefix)).toBe("baoboo 2.0.0 (commit test)");
      }, 180_000);
    }
  },
);
