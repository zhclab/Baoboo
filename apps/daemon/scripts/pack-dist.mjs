// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global process, console, Buffer */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { publicStubsPlugin } from "./lib/public-bundle.mjs";
import { builtFindings } from "../../../tools/boundary/bundles.mjs";
import { LAUNCHER, buildManifest, releasedAt } from "./lib/manifest.mjs";
import { buildVersion } from "./lib/build-version.mjs";
import { LIST_HELPER_RESOURCE, readListHelperPin } from "./lib/list-helper-pin.mjs";
import { measureKeysOf, sameKeyListed, watchKeysOf } from "./lib/key-bytes.mjs";
import { SIGNING_KEY_ENV, loadSigningKey, rawPublicKey, signFile } from "./lib/release-sign.mjs";
import { readHelperSignature, shippedHelperFindings } from "./lib/shipped-helper.mjs";
import { shrinkwrapFromPnpm } from "./lib/shrinkwrap-from-pnpm.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const daemon = path.resolve(here, "..");
const repo = path.resolve(daemon, "../..");
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const out = path.resolve(opt("--out") ?? path.join(repo, "dist-release"));
const shrinkwrap = !args.includes("--no-shrinkwrap");
if (process.env.DL_TOKEN?.trim())
  throw new Error(
    "DL_TOKEN is set, but a private download token is never baked into the package (anyone can read cli.mjs). Unset it; the address comes from --base (release-switches.json build.cli_download_base).",
  );
const base = opt("--base")?.replace(/\/+$/, "");
if (base && !/^https?:\/\/[^\s"'\\$`]+$/.test(base))
  throw new Error(
    "Use a full HTTP or HTTPS address for --base, without spaces, quotes, backslashes, dollar signs or backticks. Release builds require HTTPS. Fix it and run pack:dist again.",
  );

const unsigned = args.includes("--unsigned");
const keysFile = path.resolve(opt("--keys") ?? path.join(daemon, "packaging/release-keys.json"));
const releaseKeys = (JSON.parse(fs.readFileSync(keysFile, "utf8")).keys ?? []).filter(
  (k) => typeof k === "string" && Buffer.from(k, "base64").length === 32,
);
const watchKeys = watchKeysOf(
  JSON.parse(fs.readFileSync(keysFile, "utf8")).watch_keys,
  releaseKeys,
);
const measureKeys = measureKeysOf(
  JSON.parse(fs.readFileSync(keysFile, "utf8")).measure_keys,
  releaseKeys,
  watchKeys,
);
const signingKey = unsigned
  ? undefined
  : loadSigningKey(process.env, { keychain: args.includes("--keychain") });
if (!unsigned && !signingKey)
  throw new Error(
    `no release signing key: set ${SIGNING_KEY_ENV}, or pass --keychain on the Mac whose login Keychain holds it (scripts/release-keygen.mjs makes one). ` +
      "For a development build that nobody installs, pass --unsigned.",
  );
const testStateDir = opt("--test-state-dir");
const testAnyServer = args.includes("--test-any-server");
const requireTestPack = (flag) => {
  const official =
    JSON.parse(fs.readFileSync(path.join(daemon, "packaging/release-keys.json"), "utf8")).keys ??
    [];
  if (
    !opt("--keys") ||
    args.includes("--keychain") ||
    releaseKeys.some((k) => sameKeyListed(k, official))
  )
    throw new Error(
      `${flag} is only for a test pack signed with a throwaway key (--keys, no official key)`,
    );
};
if (testAnyServer) requireTestPack("--test-any-server");
if (testStateDir) {
  requireTestPack("--test-state-dir");
  if (!path.isAbsolute(testStateDir)) throw new Error("--test-state-dir must be an absolute path");
}
const officialPack =
  !unsigned &&
  (!opt("--keys") ||
    releaseKeys.some((k) =>
      sameKeyListed(
        k,
        JSON.parse(fs.readFileSync(path.join(daemon, "packaging/release-keys.json"), "utf8"))
          .keys ?? [],
      ),
    ));
if (officialPack) {
  const helperFile = path.join(daemon, "native/approve-helper/prebuilt/baoboo-approve-helper");
  const bad = shippedHelperFindings(readHelperSignature(helperFile), {
    adhocFallback: args.includes("--adhoc-fallback"),
  });
  if (bad.length)
    throw new Error(
      `the approval helper is not signed for release (${bad.join("; ")}). Sign it first: ` +
        'the release step that signs the helpers (sign-helpers.mjs --identity "Developer ID Application: <Name> (<TEAMID>)"), then commit the ' +
        "prebuilt files. Nothing was built.",
    );
}
if (signingKey && !releaseKeys.includes(rawPublicKey(signingKey)))
  throw new Error(
    `Choose a signing key whose public key is listed in ${keysFile}, then rerun "pnpm --filter @baoboo/daemon pack:dist" with the same options. (Installed copies would refuse a release signed with an unlisted key.)`,
  );

const listHelper = readListHelperPin(path.join(daemon, "native/list-helper"));
if (officialPack) {
  const listProblems = shippedHelperFindings(readHelperSignature(listHelper.file), {
    adhocFallback: args.includes("--adhoc-fallback"),
  });
  if (listProblems.length)
    throw new Error(
      `the list helper is not signed for release (${listProblems.join("; ")}). Use sign-helpers.mjs before pinning and packing it. Nothing was built.`,
    );
}

const pkg = JSON.parse(fs.readFileSync(path.join(daemon, "package.json"), "utf8"));
const sh = (cmd, a, cwd = repo) => execFileSync(cmd, a, { cwd, encoding: "utf8" }).trim();
const { version, commit } = buildVersion({ repo, paths: ["apps/daemon", "packages/protocol"] });

const external = Object.keys(pkg.dependencies).filter(
  (n) => !n.startsWith("@baoboo/") && n !== "tsx",
);
const dependencies = {};
for (const n of external) {
  dependencies[n] = JSON.parse(
    fs.readFileSync(path.join(daemon, "node_modules", n, "package.json"), "utf8"),
  ).version;
}

const helperSha256 = crypto
  .createHash("sha256")
  .update(fs.readFileSync(path.join(daemon, "native/roster-helper/prebuilt/baoboo-roster-helper")))
  .digest("hex");

const HELPER_WIN_NOT_SHIPPED = "not-shipped-in-this-release";

const approveHelper = path.join(daemon, "native/approve-helper/prebuilt/baoboo-approve-helper");
const approveHelperSha256 = crypto
  .createHash("sha256")
  .update(fs.readFileSync(approveHelper))
  .digest("hex");

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "baoboo-pack-"));
const pkgDir = path.join(stage, "package");
fs.mkdirSync(path.join(pkgDir, "bin"), { recursive: true });
fs.mkdirSync(path.join(pkgDir, "dist"), { recursive: true });

await build({
  entryPoints: [path.join(daemon, "src/bin.ts")],
  outfile: path.join(pkgDir, "dist/cli.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  logLevel: "warning",
  external,
  plugins: [publicStubsPlugin],
  define: {
    __BAOBOO_VERSION__: JSON.stringify(version),
    __BAOBOO_COMMIT__: JSON.stringify(commit),
    __BAOBOO_RELEASE__: "true",
    __BAOBOO_BUILT_AT__: JSON.stringify(new Date().toISOString()),
    __BAOBOO_DL_BASE__: JSON.stringify(base ?? ""),
    __BAOBOO_TEST_STATE_DIR__: JSON.stringify(testStateDir ?? ""),
    __BAOBOO_TEST_ANY_SERVER__: testAnyServer ? "true" : "false",
    __BAOBOO_HELPER_SHA256__: JSON.stringify(helperSha256),
    __BAOBOO_HELPER_SHA256_WIN__: JSON.stringify(HELPER_WIN_NOT_SHIPPED),
    __BAOBOO_APPROVE_HELPER_SHA256__: JSON.stringify(approveHelperSha256),
    __BAOBOO_LIST_HELPER_SHA256__: JSON.stringify(listHelper.sha256),
    __BAOBOO_RELEASE_PUBKEYS__: JSON.stringify(releaseKeys),
    __BAOBOO_WATCH_PUBKEYS__: JSON.stringify(watchKeys),
    __BAOBOO_MEASURE_PUBKEYS__: JSON.stringify(measureKeys),
  },
  banner: {
    js: 'import { createRequire as __baobooCreateRequire } from "node:module"; const require = __baobooCreateRequire(import.meta.url);',
  },
});
{
  const bad = builtFindings([path.join(pkgDir, "dist/cli.mjs")]);
  if (bad.length)
    throw new Error(
      `This build didn't pass Baoboo's release checks. Use the details below to check the bundle output, then rebuild:\n- ${bad.join("\n- ")}`,
    );
}
fs.writeFileSync(path.join(pkgDir, "bin/baoboo.mjs"), LAUNCHER, { mode: 0o755 });
fs.mkdirSync(path.join(pkgDir, "native"), { recursive: true });
fs.copyFileSync(approveHelper, path.join(pkgDir, "native/baoboo-approve-helper"));
fs.chmodSync(path.join(pkgDir, "native/baoboo-approve-helper"), 0o755);
fs.writeFileSync(path.join(pkgDir, LIST_HELPER_RESOURCE), listHelper.bytes, { mode: 0o755 });
fs.copyFileSync(
  path.join(daemon, "native/baoboo-icon.png"),
  path.join(pkgDir, "native/baoboo-icon.png"),
);
fs.copyFileSync(path.join(daemon, "LICENSE"), path.join(pkgDir, "LICENSE"));
fs.writeFileSync(
  path.join(pkgDir, "README.md"),
  `# Baoboo CLI ${version}\n\nInstall: use the command you were given (a private download address).\n\nAfter installing, run \`baoboo setup\`. If you get stuck, run \`baoboo doctor\`. See \`QUICKSTART.md\` in the Baoboo docs.\n`,
);
fs.writeFileSync(
  path.join(pkgDir, "package.json"),
  JSON.stringify(buildManifest({ version, commit, dependencies }), null, 2) + "\n",
);

if (shrinkwrap) {
  const { shrinkwrap: sw, versions } = shrinkwrapFromPnpm({
    lockText: fs.readFileSync(path.join(repo, "pnpm-lock.yaml"), "utf8"),
    importer: "apps/daemon",
    names: external,
    root: { name: "baoboo-cli", version },
  });
  for (const n of external)
    if (versions[n] !== dependencies[n])
      throw new Error(
        `${n}: installed ${dependencies[n]}, pnpm-lock.yaml says ${versions[n]} (run pnpm install)`,
      );
  fs.writeFileSync(path.join(pkgDir, "npm-shrinkwrap.json"), JSON.stringify(sw, null, 2) + "\n");
  execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev"], {
    cwd: pkgDir,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const m = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  m.files.push("npm-shrinkwrap.json");
  m.bundleDependencies = [...external];
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify(m, null, 2) + "\n");
}

const dl = path.join(out, "dl");
fs.mkdirSync(dl, { recursive: true });
const packed = sh("npm", ["pack", "--pack-destination", dl, "--silent"], pkgDir).split("\n").pop();
const tgzName = `baoboo-cli-${version}.tgz`;
if (packed !== tgzName)
  throw new Error(
    `npm pack produced ${packed}, expected ${tgzName}. Check the package name and version, then rerun pack:dist`,
  );
const tgz = path.join(dl, tgzName);
const sha = crypto.createHash("sha256").update(fs.readFileSync(tgz)).digest("hex");
fs.writeFileSync(`${tgz}.sha256`, `${sha}  ${tgzName}\n`);
fs.writeFileSync(
  path.join(dl, "latest.json"),
  JSON.stringify(
    {
      version,
      file: tgzName,
      sha256: sha,
      commit,
      released_at: releasedAt(process.env),
      min_node: "22",
    },
    null,
    2,
  ) + "\n",
);
const PLACEHOLDER = ":-@@BAOBOO_DL_BASE@@}";
const installSh = fs.readFileSync(path.join(daemon, "packaging/install.sh"), "utf8");
if (!installSh.includes(PLACEHOLDER))
  throw new Error(
    "install.sh lost its address placeholder (@@BAOBOO_DL_BASE@@). Restore it in packaging/install.sh, then rerun pack:dist",
  );
const KEYS_PLACEHOLDER = "@@BAOBOO_RELEASE_KEYS@@";
if (!installSh.includes(`RELEASE_KEYS="${KEYS_PLACEHOLDER}"`))
  throw new Error(
    "install.sh lost its release-key placeholder (@@BAOBOO_RELEASE_KEYS@@). Restore it in packaging/install.sh, then rerun pack:dist",
  );
const MIN_PLACEHOLDER = 'MIN_VERSION="@@BAOBOO_MIN_VERSION@@"';
if (!installSh.includes(MIN_PLACEHOLDER))
  throw new Error(
    "install.sh lost its minimum-version placeholder (@@BAOBOO_MIN_VERSION@@). Restore it in packaging/install.sh, then rerun pack:dist",
  );
if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version))
  throw new Error(
    `not a release version: ${version}. Use X.Y.Z, such as 0.3.0, in apps/daemon/package.json`,
  );
const withKeys = (text) =>
  (releaseKeys.length > 0 ? text.replace(KEYS_PLACEHOLDER, releaseKeys.join(" ")) : text).replace(
    MIN_PLACEHOLDER,
    `MIN_VERSION="${version}"`,
  );
fs.writeFileSync(
  path.join(dl, "install.sh"),
  withKeys(base ? installSh.replace(PLACEHOLDER, `:-${base}}`) : installSh),
);
if (!base)
  console.error(
    "This package has no download address. For a release, rerun with --base <https-url>.",
  );
fs.chmodSync(path.join(dl, "install.sh"), 0o755);
const signedFiles = [];
if (signingKey) {
  for (const name of ["latest.json", tgzName, "install.sh"]) {
    fs.writeFileSync(
      path.join(dl, `${name}.sig`),
      signFile(name, fs.readFileSync(path.join(dl, name)), signingKey),
    );
    signedFiles.push(name);
  }
} else
  console.error(
    "WARNING: --unsigned: this build has NO release signatures. No installer and no `baoboo update` will accept it (development only).",
  );
fs.rmSync(stage, { recursive: true, force: true });
const size = fs.statSync(tgz).size;
console.log(
  JSON.stringify(
    {
      out: dl,
      version,
      commit,
      tgz: tgzName,
      bytes: size,
      sha256: sha,
      base_baked: Boolean(base),
      signed: signedFiles,
      release_keys: releaseKeys.length,
    },
    null,
    2,
  ),
);
