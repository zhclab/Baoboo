// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global console, process */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isEntry } from "../release/entry.mjs";
import {
  pathDigest,
  publicBundleFindings,
  seesPrivateImport,
  validatedPolicy,
} from "./public-policy.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const base = (f) => path.basename(f).replace(/\.ts$/, "");

export function strayImporters(root, srcDir, cfg) {
  const compact = cfg.version === undefined ? undefined : validatedPolicy(cfg);
  const names = compact ? [] : cfg.files.map(base);
  const re = new RegExp(
    `from\\s+["'][^"']*\\/(?:${names.join("|")})(?:\\.js|\\.ts)?["']|import\\(["'][^"']*\\/(?:${names.join("|")})`,
  );
  const own = new Set(
    compact ? compact.modules.map((m) => m.path) : cfg.files.map((f) => path.resolve(root, f)),
  );
  const allowed = new Set(
    compact ? compact.importers : cfg.importers.map((f) => path.resolve(root, f)),
  );
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (
        /\.(ts|mjs|js)$/.test(e.name) &&
        !own.has(compact ? pathDigest(root, p) : p) &&
        !allowed.has(compact ? pathDigest(root, p) : p) &&
        (compact
          ? seesPrivateImport(fs.readFileSync(p, "utf8"), compact.modules)
          : re.test(fs.readFileSync(p, "utf8")))
      )
        out.push(path.relative(root, p));
    }
  };
  walk(srcDir);
  return out;
}

export const loadConfig = (root = repo) =>
  JSON.parse(fs.readFileSync(path.join(root, "tools/boundary/non-public.json"), "utf8"));

export function bundleFindings(text, inputs, cfg) {
  if (cfg.version !== undefined) return publicBundleFindings(repo, text, inputs, cfg);
  const findings = [];
  for (const f of cfg.files) {
    if (inputs.some((i) => path.resolve(repo, i) === path.resolve(repo, f)))
      findings.push(`the bundle contains ${f}`);
    const tail = f.split("/").slice(-2).join("/");
    if (text.includes(`/${tail}\n`) || text.includes(`// ${tail}\n`))
      findings.push(`the bundle contains the module ${tail}`);
  }
  for (const s of cfg.strings)
    if (text.includes(s)) findings.push(`the bundle contains the text "${s}"`);
  for (const c of cfg.capabilities ?? []) {
    const m = new RegExp(`\\b${c.array}\\s*=\\s*\\[([^\\]]*)\\]`).exec(text);
    if (!m) findings.push(`the bundle has no ${c.array} list to check`);
    else
      for (const n of c.never)
        if (m[1].includes(`"${n}"`)) findings.push(`the bundle claims ${n} in ${c.array}`);
  }
  return findings;
}

export function builtFindings(files, cfg = loadConfig()) {
  return files.flatMap((f) =>
    fs.existsSync(f)
      ? bundleFindings(fs.readFileSync(f, "utf8"), [], cfg).map((x) => `${f}: ${x}`)
      : [`${f}: no such built bundle`],
  );
}

export async function buildCli({ stubs = true } = {}) {
  const daemon = path.join(repo, "apps/daemon");
  const require = createRequire(path.join(daemon, "package.json"));
  const esbuild = require("esbuild");
  const { build } = esbuild;
  const { publicStubsPlugin } = await import(path.join(daemon, "scripts/lib/public-bundle.mjs"));
  const pkg = JSON.parse(fs.readFileSync(path.join(daemon, "package.json"), "utf8"));
  const res = await build({
    entryPoints: [path.join(daemon, "src/bin.ts")],
    write: false,
    metafile: true,
    absWorkingDir: repo,
    outfile: "out.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    legalComments: "none",
    logLevel: "error",
    external: Object.keys(pkg.dependencies).filter((n) => !n.startsWith("@baoboo/")),
    define: {
      __BAOBOO_VERSION__: '"0"',
      __BAOBOO_COMMIT__: '"0"',
      __BAOBOO_RELEASE__: "true",
      __BAOBOO_HELPER_SHA256__: '""',
      __BAOBOO_HELPER_SHA256_WIN__: '""',
      __BAOBOO_APPROVE_HELPER_SHA256__: '""',
      __BAOBOO_RELEASE_PUBKEYS__: "[]",
    },
    plugins: stubs ? [publicStubsPlugin] : [],
  });
  esbuild.stop();
  return res;
}

async function main() {
  const cfg = loadConfig();
  const argv = process.argv.slice(2);
  if (argv[0] === "--built") {
    const f = builtFindings(argv.slice(1), cfg);
    if (f.length || argv.length < 2) {
      console.error(`boundary:bundles FAILED\n- ${f.join("\n- ") || "no file given"}`);
      process.exit(1);
    }
    console.log(`boundary:bundles ok: ${argv.length - 1} built bundle(s) hold no phase-two module`);
    return;
  }
  const res = await buildCli();
  const findings = [
    ...bundleFindings(res.outputFiles[0].text, Object.keys(res.metafile.inputs), cfg),
    ...strayImporters(repo, path.join(repo, "apps/daemon/src"), cfg).map(
      (f) => `${f} imports a phase-two module and is not on the importers list`,
    ),
  ];
  if (findings.length) {
    console.error(`boundary:bundles FAILED\n- ${findings.join("\n- ")}`);
    process.exit(1);
  }
  console.log(
    `boundary:bundles ok: none of ${cfg.version === 1 ? cfg.modules.length : cfg.files.length} phase-two modules is in the bundle`,
  );
}

if (isEntry(import.meta.url)) await main();
