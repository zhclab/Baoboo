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

const meddling = (stranger: "other" | "same_package_json"): string => `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
if (here.includes(".baoboo-cli-new")) { console.log("baoboo 2.0.0 (commit test)"); }
else {
  const lib = path.resolve(here, "../..");
  const old = fs.readdirSync(lib).find((n) => n.startsWith(".baoboo-cli-old."));
  const saved = path.resolve(lib, "../..", "saved");
  const pj = fs.readFileSync(path.join(lib, old, "package.json"), "utf8");
  fs.renameSync(path.join(lib, old), saved);
  fs.mkdirSync(path.join(lib, old));
  fs.writeFileSync(path.join(lib, old, "package.json"), ${JSON.stringify(stranger)} === "same_package_json" ? pj : "{}");
  process.exit(1);
}
`;

describe.skipIf(notOn(["win32"], "install.sh is a POSIX shell script"))(
  "install.sh names the earlier copy only where it looked at it",
  () => {
    for (const stranger of ["other", "same_package_json"] as const) {
      it(`a different folder in the recovery place (${stranger}) is not taken for the earlier copy`, async () => {
        const m = machine();
        publish("1.0.0");
        expect((await install(m)).code).toBe(0);
        publish("2.0.0", { body: meddling(stranger) });
        const r = await install(m);
        expect(r.code).not.toBe(0);
        expect(r.out).toContain(
          "Baoboo couldn't confirm where your previous copy is. Contact info@heybaoboo.com before retrying.",
        );
        expect(r.out).not.toMatch(/back at|kept at|Keep that folder/);
        expect(fs.existsSync(path.join(m.prefix, "saved/package.json"))).toBe(true);
        expect(leftovers(m.prefix).length).toBe(1);
      }, 180_000);
    }

    it("an earlier copy that is really back is said to be back, and nothing is left beside it", async () => {
      const m = machine();
      publish("1.0.0");
      expect((await install(m)).code).toBe(0);
      publish("2.0.0", {
        body: `#!/usr/bin/env node\nif (!import.meta.url.includes(".baoboo-cli-new")) process.exit(1);\nconsole.log("baoboo 2.0.0 (commit test)");\n`,
      });
      const r = await install(m);
      expect(r.out).toContain("Your previous copy is back at");
      expect(runs(m.prefix)).toBe("baoboo 1.0.0 (commit test)");
      expect(leftovers(m.prefix)).toEqual([]);
    }, 180_000);
  },
);
