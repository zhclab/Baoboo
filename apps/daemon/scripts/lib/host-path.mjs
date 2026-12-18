// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
/* global console, process */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SYSTEM_DIRS = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
export const NODE_TOOLS = ["npm", "npx", "pnpm"];

export function findOnPath(name, searchPath) {
  for (const d of String(searchPath ?? "").split(path.delimiter)) {
    if (!d) continue;
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      if (fs.statSync(p).isFile()) return p;
    } catch {
    }
  }
  return undefined;
}

export function baobooOnPath(searchPath) {
  const r = spawnSync("/bin/sh", ["-c", "command -v baoboo || true"], {
    env: { PATH: searchPath },
    encoding: "utf8",
  });
  return (r.stdout ?? "").trim();
}

export class HostPathRefused extends Error {}

export const REAL_CLI_PLACES = (home) => [
  path.join(home, ".local/bin/baoboo"),
  path.join(home, ".baoboo/bin/baoboo"),
  "/opt/homebrew/bin/baoboo",
  "/usr/local/bin/baoboo",
  "/Applications/Baoboo.app",
  path.join(home, "Applications/Baoboo.app"),
];

export const REAL_DATA_PLACES = (home, env = {}) => {
  const appId = "com.heybaoboo.desktop";
  const roaming = env.APPDATA || path.join(home, "AppData", "Roaming");
  const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  return [
    path.join(home, ".baoboo"),
    path.join(home, "Library", "Application Support", appId),
    path.join(home, "Library", "Application Support", "Baoboo"),
    path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "baoboo"),
    path.join(env.XDG_DATA_HOME || path.join(home, ".local", "share"), appId),
    path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), appId),
    path.join(roaming, appId),
    path.join(local, appId),
    path.join(local, "Baoboo"),
  ];
};

export const SCRATCH_HOME_MARK = ".baoboo-scratch-home";

function isEmptyScratchHome(dir) {
  try {
    const names = fs.readdirSync(dir);
    return names.length === 1 && names[0] === SCRATCH_HOME_MARK;
  } catch {
    return false;
  }
}

function hostConfigRoutes(home) {
  const out = [];
  const claude = path.join(home, ".claude.json");
  try {
    const j = JSON.parse(fs.readFileSync(claude, "utf8"));
    const entries = [
      ["", j?.mcpServers],
      ...Object.entries(j?.projects ?? {}).map(([k, v]) => [` (project ${k})`, v?.mcpServers]),
    ];
    for (const [where, servers] of entries)
      for (const [name, e] of Object.entries(servers ?? {}))
        if (/baoboo/i.test(name) && (e?.command || e?.url))
          out.push(`the MCP server "${name}" in ${claude}${where}`);
  } catch {
  }
  const codex = path.join(home, ".codex", "config.toml");
  try {
    const t = fs.readFileSync(codex, "utf8");
    for (const m of t.matchAll(/^\s*\[\s*mcp_servers\.["']?([^\]"']*baoboo[^\]"']*)["']?\s*\]/gim))
      out.push(`the MCP server "${m[1]}" in ${codex}`);
  } catch {
  }
  return out;
}

const exists = (p) => {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

export function npmGlobalRoots(
  fromPath = process.env.PATH ?? "",
  home = os.userInfo().homedir,
  env = process.env,
) {
  const prefixes = new Set();
  const fromBin = (bin) => {
    try {
      const real = fs.realpathSync(bin);
      const i = real.lastIndexOf(`${path.sep}lib${path.sep}node_modules${path.sep}`);
      prefixes.add(i >= 0 ? real.slice(0, i) : path.dirname(path.dirname(real)));
    } catch {
    }
  };
  fromBin(process.execPath);
  for (const d of String(fromPath).split(path.delimiter)) {
    if (!d) continue;
    const npm = path.join(d, "npm");
    if (exists(npm)) fromBin(npm);
  }
  for (const v of [env.npm_config_prefix, env.NPM_CONFIG_PREFIX])
    if (v) prefixes.add(path.resolve(v));
  try {
    const rc = fs.readFileSync(path.join(home, ".npmrc"), "utf8");
    const m = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(rc);
    if (m) prefixes.add(path.resolve(m[1].replace(/^~(?=\/|$)/, home)));
  } catch {
  }
  return [...prefixes].map((p) => path.join(p, "lib", "node_modules"));
}

export function realBaobooRoutes(o = {}) {
  const env = o.env ?? process.env;
  const homes =
    o.realHome !== undefined
      ? [o.realHome]
      : [
          ...new Set(
            [env.BAOBOO_TEST_REAL_HOME, o.accountHome ?? os.userInfo().homedir]
              .filter(Boolean)
              .map((h) => path.resolve(h)),
          ),
        ];
  const fromPath = o.fromPath ?? env.PATH ?? "";
  const found = [];
  const configs = homes.flatMap((h) => REAL_DATA_PLACES(h, env));
  if (env.BAOBOO_HOME && !isEmptyScratchHome(env.BAOBOO_HOME))
    configs.push(path.resolve(env.BAOBOO_HOME));
  for (const c of new Set(configs)) if (exists(c)) found.push(`the Baoboo data folder ${c}`);
  for (const h of homes) found.push(...hostConfigRoutes(h));
  for (const k of ["BAOBOO_TOKEN", "BAOBOO_PAIRING_TOKEN", "BAOBOO_DEVICE_TOKEN"])
    if (env[k]) found.push(`${k} in the environment`);
  if (/heybaoboo\.com/i.test(env.BAOBOO_SERVER ?? ""))
    found.push(`BAOBOO_SERVER=${env.BAOBOO_SERVER}`);
  for (const d of fromPath.split(path.delimiter)) {
    if (!d) continue;
    const p = path.join(d, "baoboo");
    if (exists(p)) found.push(`the baoboo CLI at ${p}`);
  }
  for (const p of o.places ?? [...new Set(homes.flatMap((h) => REAL_CLI_PLACES(h)))])
    if (exists(p)) found.push(`the baoboo CLI at ${p}`);
  const roots = o.npmRoots ?? [...new Set(homes.flatMap((h) => npmGlobalRoots(fromPath, h, env)))];
  for (const root of roots) {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
    }
    for (const n of names) {
      if (/baoboo/i.test(n)) found.push(`the npm global package ${path.join(root, n)}`);
      else if (n.startsWith("@")) {
        let inner = [];
        try {
          inner = fs.readdirSync(path.join(root, n));
        } catch {
        }
        for (const m of inner)
          if (/baoboo/i.test(m)) found.push(`the npm global package ${path.join(root, n, m)}`);
      }
    }
  }
  return [...new Set(found)];
}

export function refuseRealBaoboo(o = {}) {
  const routes = realBaobooRoutes(o);
  if (routes.length)
    throw new HostPathRefused(
      `REFUSED: the measured host could reach the real Baoboo (${routes.join("; ")}); nothing ran. ` +
        "Run real-host measurements from a computer account where Baoboo is not installed and not signed in.",
    );
}

export function hostBaobooHome(scratch) {
  const dir = path.join(scratch, "baoboo-home");
  fs.mkdirSync(dir, { recursive: true });
  const mark = path.join(dir, SCRATCH_HOME_MARK);
  if (!fs.existsSync(mark))
    fs.writeFileSync(mark, "made by the real-host harness for the measured host\n");
  return dir;
}

export function hostOnlyPath(
  binDir,
  hosts = ["claude"],
  fromPath = process.env.PATH ?? "",
  realCheck = {},
) {
  refuseRealBaoboo({ fromPath, ...realCheck });
  fs.mkdirSync(binDir, { recursive: true });
  const link = (name, target) => {
    if (!target) return;
    if (name === "baoboo")
      throw new HostPathRefused(
        `REFUSED: "${target}" is a baoboo CLI; a real-host run never hands one to the host`,
      );
    const at = path.join(binDir, name);
    fs.rmSync(at, { force: true });
    fs.symlinkSync(fs.realpathSync(target), at);
  };
  link("node", process.execPath);
  for (const t of NODE_TOOLS) link(t, findOnPath(t, fromPath));
  for (const h of hosts) {
    const target = h.includes(path.sep)
      ? fs.existsSync(h)
        ? h
        : undefined
      : findOnPath(h, fromPath);
    link(path.basename(h), target);
  }
  const out = [binDir, ...SYSTEM_DIRS].join(path.delimiter);
  const found = baobooOnPath(out);
  if (found)
    throw new HostPathRefused(
      `REFUSED: the PATH for the measured host still finds a baoboo CLI (${found}); nothing ran`,
    );
  return out;
}

const GAP = String.raw`(?:\r?\n|\r|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\^_])`;
const escapeRe = (c) => c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
// eslint-disable-next-line no-control-regex
const OPEN_ESC_AT_END = /^\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?)?$/;
const tokenPattern = (t) => new RegExp([...t].map(escapeRe).join(`${GAP}*`), "g");

export function maskTokens(text, tokens) {
  let s = String(text);
  for (const t of tokens)
    if (t)
      s = s.replace(tokenPattern(t), (m) => "[run token]" + (m.match(/\r?\n|\r/g) ?? []).join(""));
  return s;
}

export function maskHoldFrom(text, tokens) {
  const s = String(text);
  const gap = new RegExp(`^${GAP}`);
  let from = s.length;
  for (const t of tokens) {
    if (!t) continue;
    for (let i = s.indexOf(t[0]); i >= 0 && i < from; i = s.indexOf(t[0], i + 1)) {
      let j = i;
      let k = 0;
      while (j < s.length && k < t.length) {
        if (s[j] === t[k]) {
          j += 1;
          k += 1;
          continue;
        }
        const g = k > 0 ? gap.exec(s.slice(j)) : null;
        if (!g) break;
        j += g[0].length;
      }
      const partEsc = k > 0 && k < t.length && OPEN_ESC_AT_END.test(s.slice(j));
      if ((j >= s.length && k < t.length) || partEsc) from = i;
    }
  }
  return from;
}

export function maskStream(tokens) {
  let held = "";
  return {
    push(d) {
      held = maskTokens(held + d, tokens);
      const lineEnd = Math.max(held.lastIndexOf("\n"), held.lastIndexOf("\r")) + 1;
      const cut = Math.min(lineEnd, maskHoldFrom(held, tokens));
      if (cut <= 0) return "";
      const out = held.slice(0, cut);
      held = held.slice(cut);
      return out;
    },
    end() {
      const s = held;
      held = "";
      return s;
    },
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [binDir, ...hosts] = process.argv.slice(2);
  if (!binDir) {
    console.error("usage: host-path.mjs <bin folder> [host]...");
    process.exit(2);
  }
  try {
    const p = hostOnlyPath(path.resolve(binDir), hosts.length ? hosts : ["claude"]);
    hostBaobooHome(path.resolve(binDir));
    process.stdout.write(`${p}\n`);
  } catch (e) {
    console.error(e instanceof HostPathRefused ? e.message : String(e));
    process.exit(3);
  }
}
