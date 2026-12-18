// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const realHome = () => os.userInfo().homedir;

const sha = (file) => {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) return "-";
    return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
  } catch {
    return "-";
  }
};

function entry(file) {
  try {
    const st = fs.lstatSync(file);
    return { mtimeMs: st.mtimeMs, size: st.size, sha: st.isFile() ? sha(file) : "-" };
  } catch {
    return null;
  }
}

function listing(dir, out = {}) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return out;
  }
  out[dir] = entry(dir);
  for (const n of names.sort()) {
    const p = path.join(dir, n);
    const e = entry(p);
    out[p] = e;
    if (e && fs.lstatSync(p).isDirectory()) listing(p, out);
  }
  return out;
}

function baobooEntries(home) {
  const out = {};
  try {
    const d = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
    out.claudeJson = JSON.stringify(d?.mcpServers?.baoboo ?? null);
  } catch {
    out.claudeJson = "unreadable";
  }
  try {
    const t = fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    const m = t.match(/\[mcp_servers\.baoboo\][\s\S]*?(?=\n\[|$)/);
    out.codexToml = m ? m[0] : null;
  } catch {
    out.codexToml = "unreadable";
  }
  return out;
}

export const SCRATCH_PROJECT =
  /^(\/private)?\/(tmp|var\/folders|var\/tmp)\/|(^|\/)(baoboo-test-run-|baoboo-e2e-|baoboo-[\w-]+-e2e|bb-smoke)/;
export const TEST_TEXT =
  /(\/private)?\/(tmp|var\/folders|var\/tmp)\/|(^|[/\\"'=\s])(baoboo-test-run-|baoboo-e2e-|baoboo-[\w-]+-e2e|bb-smoke)/;

export const claudeConfigFiles = (home, configDirs = []) => [
  path.join(home, ".claude.json"),
  path.join(home, ".claude", ".claude.json"),
  ...configDirs.map((d) => path.join(d, ".claude.json")),
];

export function readConfig(f) {
  for (let i = 0; ; i++) {
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch (e) {
      if (e && e.code === "ENOENT") return { state: "absent" };
    }
    if (text !== undefined)
      try {
        return { state: "ok", json: JSON.parse(text) };
      } catch {
      }
    if (i >= 9) return { state: "unreadable" };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
  }
}

export function claudeProjects(home, configDirs = []) {
  const out = {};
  for (const f of claudeConfigFiles(home, configDirs)) {
    const r = readConfig(f);
    out[f] = r.state === "ok" ? { state: "ok", keys: Object.keys(r.json?.projects ?? {}) } : r;
  }
  return out;
}

export function registrations(home, configDirs = [], appFiles = [], appServers = {}) {
  const out = {};
  for (const f of claudeConfigFiles(home, configDirs)) {
    const r = readConfig(f);
    out[f] = r.state === "ok" ? JSON.stringify(r.json?.mcpServers ?? null) : `<${r.state}>`;
  }
  const codex = path.join(home, ".codex", "config.toml");
  try {
    out[codex] = fs
      .readFileSync(codex, "utf8")
      .split(/\n(?=\[)/)
      .filter((b) => /^\[mcp_servers[.\]]/.test(b))
      .join("\n");
  } catch (e) {
    out[codex] = e && e.code === "ENOENT" ? "<absent>" : "<unreadable>";
  }
  for (const f of appFiles) {
    if (f in out) continue;
    if (appServers[f] !== undefined) {
      out[f] = appServers[f];
      continue;
    }
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch (e) {
      out[f] = e && e.code === "ENOENT" ? "<absent>" : "<unreadable>";
      continue;
    }
    out[f] = `sha ${sha(f)}${TEST_TEXT.test(text) ? " names a test folder" : ""}`;
  }
  return out;
}

export function registrationChanges(file, x, y) {
  const isObj = (t) => {
    try {
      const v = JSON.parse(t);
      return !!v && typeof v === "object" && !Array.isArray(v);
    } catch {
      return false;
    }
  };
  if (file.endsWith(".claude.json") || isObj(x) || isObj(y)) {
    const parse = (t) => {
      try {
        const v = JSON.parse(t);
        return v && typeof v === "object" ? v : {};
      } catch {
        return {};
      }
    };
    const pa = parse(x);
    const pb = parse(y);
    const out = [];
    for (const n of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
      const before = n in pa ? JSON.stringify(pa[n]) : "<absent>";
      const after = n in pb ? JSON.stringify(pb[n]) : "<absent>";
      if (before !== after) out.push({ name: n, before, after });
    }
    if (out.length > 0) return out;
  }
  if (file.endsWith("config.toml")) {
    const tables = (t) => {
      const m = {};
      if (t.startsWith("<")) return m;
      for (const b of t.split(/\n(?=\[)/)) {
        const n = /^\[mcp_servers\.("[^"]*"|[^.\]]+)/.exec(b)?.[1]?.replace(/"/g, "");
        if (n) m[n] = (m[n] ?? "") + b.trimEnd() + "\n";
      }
      return m;
    };
    const ta = tables(x);
    const tb = tables(y);
    const out = [];
    for (const n of new Set([...Object.keys(ta), ...Object.keys(tb)])) {
      const before = ta[n] ?? "<absent>";
      const after = tb[n] ?? "<absent>";
      if (before !== after) out.push({ name: n, before, after });
    }
    if (out.length > 0) return out;
  }
  return [{ name: "(file)", before: x, after: y }];
}

function runRootForms(root) {
  if (!root) return [];
  const forms = new Set([root, root.replace(/^\/private(?=\/)/, ""), `/private${root}`]);
  try {
    forms.add(fs.realpathSync(root));
  } catch {
  }
  return [...forms];
}

function runMentions(files, roots, logins = []) {
  const out = {};
  if (roots.length === 0) return out;
  const esc = (r) => r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const any = new RegExp(
    [...roots]
      .sort((x, y) => y.length - x.length)
      .map(esc)
      .join("|"),
    "g",
  );
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    if (logins.includes(f)) {
      try {
        const j = JSON.parse(text);
        if (j && typeof j === "object" && j.projects && typeof j.projects === "object")
          text = JSON.stringify({
            ...j,
            projects: Object.values(j.projects).map((v) => (v && typeof v === "object" ? v : {})),
          });
      } catch {
      }
    }
    out[f] = (text.match(any) ?? []).length;
  }
  return out;
}

export function snapshot(home = realHome(), configDirs = [], appFiles = [], o = {}) {
  const files = {};
  for (const f of [
    path.join(home, ".claude.json"),
    path.join(home, ".codex", "config.toml"),
    path.join(home, ".codex", "auth.json"),
  ])
    files[f] = entry(f);
  const appSupport = path.join(home, "Library", "Application Support", "Baoboo");
  const known = claudeConfigFiles(home, configDirs);
  const accounts = appFiles.filter(
    (f) => path.basename(f) === ".claude.json" && !known.includes(f),
  );
  const watchedDirs = [...configDirs, ...accounts.map((f) => path.dirname(f))];
  const runRoots = runRootForms(o.runRoot);
  const watchedFiles = [
    ...new Set([
      ...claudeConfigFiles(home, watchedDirs),
      path.join(home, ".codex", "config.toml"),
      ...appFiles,
    ]),
  ];
  return {
    home,
    files,
    appSupport: listing(appSupport),
    entries: baobooEntries(home),
    projects: claudeProjects(home, watchedDirs),
    registrations: registrations(home, watchedDirs, appFiles, o.appServers?.() ?? {}),
    logins: configDirs.map((d) => path.join(d, ".claude.json")),
    accounts,
    runRoots,
    runMentions: runMentions(
      watchedFiles,
      runRoots,
      configDirs.map((d) => path.join(d, ".claude.json")),
    ),
  };
}

export function diff(a, b) {
  const changed = [];
  const note = [];
  for (const [f, x] of Object.entries(a.files)) {
    const y = b.files[f];
    const same = JSON.stringify(x) === JSON.stringify(y);
    if (same) continue;
    const line = `${f}: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`;
    if (f.endsWith(".claude.json")) note.push(line);
    else changed.push(line);
  }
  for (const k of new Set([...Object.keys(a.appSupport), ...Object.keys(b.appSupport)]))
    if (JSON.stringify(a.appSupport[k]) !== JSON.stringify(b.appSupport[k]))
      changed.push(
        `${k}: ${JSON.stringify(a.appSupport[k])} -> ${JSON.stringify(b.appSupport[k])}`,
      );
  for (const k of Object.keys(a.entries))
    if (a.entries[k] !== b.entries[k])
      changed.push(`baoboo tool entry in ${k} changed: ${a.entries[k]} -> ${b.entries[k]}`);
  const unread = new Set();
  for (const [when, snap] of [
    ["start", a],
    ["end", b],
  ])
    for (const [f, x] of Object.entries(snap.registrations ?? {}))
      if (x === "<unreadable>" && !unread.has(f)) {
        unread.add(f);
        changed.push(
          `a host config could not be read at the ${when} of the run: ${f} (what the run did to it is NOT CHECKED)`,
        );
      }
  for (const [f, x] of Object.entries(a.registrations ?? {})) {
    const y = (b.registrations ?? {})[f] ?? "<absent>";
    if (unread.has(f) || x === y) continue;
    for (const d of registrationChanges(f, x, y)) {
      const line = `${f}: ${d.name}: ${d.before.slice(0, 300)} -> ${d.after.slice(0, 300)}`;
      const ours =
        TEST_TEXT.test(d.after) ||
        TEST_TEXT.test(d.before) ||
        / names a test folder$/.test(d.after);
      if (ours) changed.push(`a host registration names a test folder in the real config ${line}`);
      else if (d.name === "baoboo")
        changed.push(`the baoboo registration changed during the run in the real config ${line}`);
      else note.push(`a host registration changed (reported; the owner's own change?) ${line}`);
    }
  }
  for (const [f, n] of Object.entries(b.runMentions ?? {})) {
    const m = (a.runMentions ?? {})[f] ?? 0;
    if (n > m) changed.push(`a real config names this run's own folder (${m} -> ${n} times): ${f}`);
  }
  for (const [f, y] of Object.entries(b.projects ?? {})) {
    const x = (a.projects ?? {})[f];
    if (unread.has(f) || y.state !== "ok" || !x || x.state === "unreadable") continue;
    const had = new Set(x.state === "ok" ? x.keys : []);
    const login = (b.logins ?? []).includes(f);
    const account = !login && (b.accounts ?? []).includes(f);
    const roots = b.runRoots ?? [];
    const ofThisRun = (k) => roots.some((r) => k === r || k.startsWith(`${r}/`));
    for (const k of y.keys)
      if (!had.has(k) && SCRATCH_PROJECT.test(k) && account && !ofThisRun(k))
        note.push(
          `a temporary folder was recorded as a project by another program, not this run (a live session?): ${f}: ${k}`,
        );
      else if (!had.has(k) && SCRATCH_PROJECT.test(k))
        (login ? note : changed).push(
          login
            ? `a project was recorded in the test login by its own Claude Code (reported, not a leak): ${f}: ${k}`
            : `a test folder was added to the real Claude Code config ${f} as a project: ${k}`,
        );
  }
  return { changed, note };
}
