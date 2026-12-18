// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { acquireTurn, holdThroughChildClose, type Turn } from "../src/session-bind/window-turn.js";

const roots: string[] = [];
function queue(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turn-mutex-"));
  roots.push(dir);
  return path.join(dir, "queue");
}
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

it("an earlier sort key and wall-clock change cannot preempt an active local holder", async () => {
  vi.useFakeTimers();
  const dir = queue();
  const first = (await acquireTurn(dir, undefined, { now: () => 2000 }))!;
  const control = new AbortController();
  let next: Turn | undefined;
  const pending = acquireTurn(dir, control.signal, {
    now: () => 1000,
    pollMs: 10,
    mono: () => 0,
  }).then((result) => (next = result));
  try {
    await vi.advanceTimersByTimeAsync(30);
    expect(next).toBeUndefined();
    first.release();
    await vi.advanceTimersByTimeAsync(10);
    expect(await pending).toBeDefined();
  } finally {
    control.abort();
    first.release();
    next?.release();
  }
});
it("after a synthetic process exits, competing waiters still take the kernel turn one at a time", async () => {
  const dir = queue();
  fs.mkdirSync(dir);
  const db = path.join(dir, ".window-holder.db");
  const sqlite = createRequire(import.meta.url).resolve("better-sqlite3");
  const child = spawn(process.execPath, [
    "-e",
    "const DB = require(process.argv[1]); const db = new DB(process.argv[2]);" +
      "db.exec('BEGIN EXCLUSIVE'); console.log('held'); process.stdin.resume();",
    sqlite,
    db,
  ]);
  const closed = once(child, "close");
  const control = new AbortController();
  let first: Turn | undefined;
  let second: Turn | undefined;
  try {
    const ready = once(child.stdout, "data").then(([b]) => String(b).trim());
    expect(await Promise.race([ready, closed.then(() => "child closed")])).toBe("held");
    const a = acquireTurn(dir, control.signal, { now: () => 1000, pollMs: 5 }).then(
      (t) => (first = t),
    );
    const b = acquireTurn(dir, control.signal, { now: () => 2000, pollMs: 5 }).then(
      (t) => (second = t),
    );
    child.kill();
    await closed;
    expect(await a).toBeDefined();
    expect(second).toBeUndefined();
    first!.release();
    expect(await b).toBeDefined();
  } finally {
    child.kill();
    control.abort();
    first?.release();
    second?.release();
  }
});

it("a settled request does not release a live process's turn before close", () => {
  const child = Object.assign(new EventEmitter(), { pid: 123, kill: vi.fn() });
  const release = vi.fn();
  holdThroughChildClose(child, release);
  child.kill();
  expect(child.kill).toHaveBeenCalledTimes(1);
  child.emit("error");
  expect(release).not.toHaveBeenCalled();
  child.emit("close");
  child.emit("close");
  expect(release).toHaveBeenCalledTimes(1);
});

it("a spawn failure with no live child releases once", () => {
  const child = new EventEmitter();
  const release = vi.fn();
  holdThroughChildClose(child, release);
  child.emit("error");
  child.emit("close");
  expect(release).toHaveBeenCalledTimes(1);
});

it("falls back for a genuine unusable path but does not replace a damaged holder file", async () => {
  const dir = queue();
  fs.writeFileSync(dir, "not a directory");
  const fallback = await acquireTurn(path.join(dir, "child"));
  expect(fallback).toBeDefined();
  fallback!.release();
  fs.rmSync(dir);
  fs.mkdirSync(dir);
  const db = path.join(dir, ".window-holder.db");
  const damaged = "not a database".repeat(256);
  fs.writeFileSync(db, damaged);
  await expect(acquireTurn(dir)).rejects.toThrow();
  expect(fs.readFileSync(db, "utf8")).toBe(damaged);
  expect(fs.readdirSync(dir)).toEqual([".window-holder.db"]);
});
