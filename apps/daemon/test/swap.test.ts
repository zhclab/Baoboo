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
  fs.mkdirSync(path.join(home, "tmp"));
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
        TMPDIR: path.join(m.home, "tmp"),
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

function shim(m: { home: string }): string {
  const dir = path.join(m.home, "shim");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "mv");
  fs.writeFileSync(
    f,
    `#!/bin/sh
n=$(cat "$SHIM_COUNT" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$SHIM_COUNT"
if [ "$n" = "$SHIM_KILL_AT" ] && [ "$SHIM_WHEN" = before ]; then kill -9 $PPID; exit 1; fi
/bin/mv "$@"; rc=$?
if [ "$n" = "$SHIM_KILL_AT" ] && [ "$SHIM_WHEN" = after ]; then kill -9 $PPID; exit 1; fi
exit $rc
`,
    { mode: 0o755 },
  );
  return dir;
}

describe.skipIf(notOn(["win32"], "install.sh is a POSIX shell script"))(
  "a stop at any step of the swap",
  () => {
    it("every step: stopped before or after it, the earlier or the new program is complete, and the next run settles the rest", async () => {
      const probe = machine();
      publish("1.0.0");
      expect((await install(probe)).code).toBe(0);
      publish("2.0.0");
      const count = path.join(probe.home, "count");
      const sh = shim(probe);
      const env = (at: number, when: string, h: { home: string }): Record<string, string> => ({
        PATH: `${sh}:${process.env.PATH}`,
        SHIM_COUNT: path.join(h.home, "count"),
        SHIM_KILL_AT: String(at),
        SHIM_WHEN: when,
      });
      expect((await install(probe, env(999, "before", probe))).code).toBe(0);
      const total = Number(fs.readFileSync(count, "utf8"));
      expect(total).toBeGreaterThanOrEqual(2);
      expect(runs(probe.prefix)).toContain("2.0.0");

      const gaps: string[] = [];
      for (let at = 1; at <= total; at++)
        for (const when of ["before", "after"]) {
          const m = machine();
          publish("1.0.0");
          expect((await install(m)).code).toBe(0);
          publish("2.0.0");
          const s = shim(m);
          const e = (a: number, w: string): Record<string, string> => ({
            ...env(a, w, m),
            PATH: `${s}:${process.env.PATH}`,
          });
          fs.rmSync(path.join(m.home, "count"), { force: true });
          const cut = await install(m, e(at, when));
          expect(cut.code, `step ${at} ${when}`).not.toBe(0);
          const live = path.join(lib(m.prefix), "baoboo-cli");
          if (!fs.existsSync(live)) gaps.push(`${at} ${when}`);
          else expect(runs(m.prefix), `step ${at} ${when}`).toMatch(/baoboo [12]\.0\.0/);
          await install(m, { BAOBOO_DL_BASE: "http://127.0.0.1:9/dl" });
          expect(fs.existsSync(live), `step ${at} ${when}: live place after an offline run`).toBe(
            true,
          );
          expect(runs(m.prefix), `step ${at} ${when}: offline`).toMatch(/baoboo [12]\.0\.0/);
          const again = await install(m);
          expect(again.code, `step ${at} ${when}: ${again.out}`).toBe(0);
          expect(runs(m.prefix), `step ${at} ${when}`).toContain("2.0.0");
          expect(fs.existsSync(path.join(lib(m.prefix), ".baoboo-swap")), `${at} ${when}`).toBe(
            false,
          );
          const temp = fs.readdirSync(path.join(m.home, "tmp")).filter((n) => n.startsWith("tmp."));
          expect(temp, `${at} ${when}`).toEqual([]);
          const half = fs
            .readdirSync(lib(m.prefix))
            .filter((n) => n.startsWith(".baoboo-cli-new."));
          expect(half, `${at} ${when}`).toEqual([]);
        }
      expect(gaps.length).toBeLessThanOrEqual(2);
    }, 600_000);

    it("a note that names a folder this installer did not make is dropped and nothing is moved", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      const victim = path.join(m.home, "victim");
      fs.mkdirSync(victim);
      fs.writeFileSync(
        path.join(lib(m.prefix), ".baoboo-swap"),
        `old=${victim}\nnew=${victim}\nversion=1.0.0\nold_id=1\nnew_id=2\n`,
      );
      fs.rmSync(path.join(lib(m.prefix), "baoboo-cli"), { recursive: true });
      publish("2.0.0");
      expect((await install(m)).code).toBe(0);
      expect(fs.existsSync(victim)).toBe(true);
    }, 120_000);
  },
);
