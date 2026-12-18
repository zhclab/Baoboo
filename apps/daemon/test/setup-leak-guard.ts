// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { teardownTemp } from "./leak-guard-teardown.js";

const base = process.env.BAOBOO_TEST_RUN_ROOT
  ? path.join(process.env.BAOBOO_TEST_RUN_ROOT, "tmp")
  : undefined;
if (!base)
  throw new Error("leak guard: the harness did not prepare a run folder (vitest.config.ts)");
const fileTmp = fs.mkdtempSync(path.join(base, "f-"));
process.env.TMPDIR = fileTmp;

function descendants(): Map<number, string> {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const kids = new Map<number, number[]>();
  const cmd = new Map<number, string>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    cmd.set(pid, m[3]!);
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const found = new Map<number, string>();
  const walk = (p: number): void => {
    for (const c of kids.get(p) ?? []) {
      if (c === process.pid) continue;
      if (/^\s*ps\s+-axo/.test(cmd.get(c) ?? "")) continue;
      found.set(c, (cmd.get(c) ?? "").slice(0, 400));
      walk(c);
    }
  };
  walk(process.pid);
  return found;
}

function resources(): Record<string, number> {
  const r: Record<string, number> = {};
  for (const t of process.getActiveResourcesInfo()) r[t] = (r[t] ?? 0) + 1;
  return r;
}

const WATCHED = ["ChildProcess", "TCPServerWrap", "PipeServerWrap", "Timeout", "TCPSocketWrap"];

const pending = new Map<unknown, string>();
const realSet = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
  const stack = (new Error().stack ?? "")
    .split("\n")
    .filter((l) => l.includes("/apps/daemon/") && !l.includes("setup-leak-guard"))
    .slice(0, 9)
    .join(" <- ")
    .replace(/\s+at\s+/g, " ")
    .replace(/\/Volumes\/[^ ]*?\/apps\/daemon\//g, "");
  const t = realSet(
    ((...a: unknown[]) => {
      pending.delete(t);
      return fn(...a);
    }) as never,
    ms,
    ...rest,
  );
  pending.set(t, stack);
  return t;
}) as typeof setTimeout;
globalThis.clearTimeout = ((t: never) => {
  pending.delete(t);
  return realClear(t);
}) as typeof clearTimeout;

let before = new Map<number, string>();
let beforeRes: Record<string, number> = {};
beforeAll(() => {
  before = descendants();
  beforeRes = resources();
});

afterAll(async () => {
  const problems: string[] = [];
  let after = descendants();
  for (
    let i = 0;
    i < 20 && [...after.entries()].some(([p, c]) => !before.has(p) && !/<defunct>/.test(c));
    i++
  ) {
    await new Promise((r) => setTimeout(r, 50));
    after = descendants();
  }
  for (const [p, c] of after) if (/<defunct>/.test(c)) after.delete(p);
  for (const [pid, c] of after)
    if (!before.has(pid)) problems.push(`child process still running: pid ${pid}: ${c}`);
  const excess = (): string[] =>
    WATCHED.flatMap((t) => {
      const d = (resources()[t] ?? 0) - (beforeRes[t] ?? 0);
      return d > 0 ? [`${d} more ${t} handle(s) open than at the start of the file`] : [];
    });
  for (let i = 0; i < 40 && excess().length; i++) await new Promise((r) => setTimeout(r, 50));
  problems.push(...excess());
  if (excess().some((e) => /Timeout/.test(e)))
    for (const [t, where] of pending)
      if (!(t as { hasRef?: () => boolean }).hasRef || (t as { hasRef: () => boolean }).hasRef())
        problems.push(`  pending timer created at: ${where || "(not from this package)"}`);
  let left: string[] = [];
  try {
    left = fs
      .readdirSync(fileTmp)
      .filter((n) => n !== "node-compile-cache" && !n.startsWith("tsx-"));
  } catch {
  }
  const me = path.basename(expect.getState().testPath ?? "");
  const known = new Set<string>(
    JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, "leak-guard-known-temp.json"), "utf8"),
    ),
  );
  if (known.has(me) && left.length === 0)
    problems.push(
      `${me} no longer leaves temp files: remove it from test/leak-guard-known-temp.json`,
    );
  if (known.has(me)) left = [];
  if (left.length)
    problems.push(
      `temp folder not cleaned up (${fileTmp}): ${left.slice(0, 8).join(", ")}${left.length > 8 ? ", ..." : ""}`,
    );
  problems.push(
    ...(await teardownTemp(fileTmp, new Map([...after].filter(([pid]) => !before.has(pid))))),
  );
  if (problems.length)
    throw new Error(`leak guard: this test file left things behind:\n  ${problems.join("\n  ")}`);
});
