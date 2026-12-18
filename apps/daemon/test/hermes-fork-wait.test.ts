// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("better-sqlite3", async (orig) =>
  (await import("./lock-open-recorder.js")).recordingSqlite(orig),
);
import Database from "better-sqlite3";
import { forkSessionByCopy } from "../src/tasks/hermes-task.js";
import { sqliteOpensDuring } from "./lock-open-recorder.js";

const daemonRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA =
  "CREATE TABLE system_prompts(hash TEXT PRIMARY KEY, body TEXT);" +
  "CREATE TABLE sessions(id TEXT PRIMARY KEY, system_prompt_hash TEXT, model TEXT);" +
  "CREATE TABLE messages(id INTEGER PRIMARY KEY, session_id TEXT, content TEXT);";

let tmp: string;
const kids: ChildProcess[] = [];
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-fork-"));
});
afterEach(() => {
  for (const k of kids.splice(0)) k.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });
});

function stores(): { src: string; dest: string } {
  const src = path.join(tmp, "src.db");
  const dest = path.join(tmp, "dest.db");
  const a = new Database(src);
  a.exec(
    SCHEMA +
      "INSERT INTO system_prompts VALUES('h','p');INSERT INTO sessions VALUES('s1','h','m');" +
      "INSERT INTO messages(session_id,content) VALUES('s1','PINEAPPLE');",
  );
  a.close();
  const b = new Database(dest);
  b.exec(SCHEMA);
  b.close();
  return { src, dest };
}

async function hold(file: string): Promise<void> {
  const p = spawn(
    process.execPath,
    [
      "-e",
      `const D=require("better-sqlite3");const d=new D(${JSON.stringify(file)});d.exec("BEGIN EXCLUSIVE");` +
        `process.stdout.write("held\\n");setInterval(()=>{},1000);`,
    ],
    { cwd: daemonRoot, stdio: ["ignore", "pipe", "inherit"] },
  );
  kids.push(p);
  await new Promise<void>((r) => p.stdout!.once("data", () => r()));
}

const fx = () => ({
  scratchDir: path.join(tmp, "snap"),
  endpoint: { baseUrl: "http://127.0.0.1:4321/v1", model: "relay-model" },
});

describe("the Hermes fork never sleeps on the thread for another process's lock", () => {
  it("every store the fork opens is opened with no busy wait", async () => {
    const { src, dest } = stores();
    const { r, opens, waits } = await sqliteOpensDuring(() =>
      forkSessionByCopy({ sourceDb: src, sessionId: "s1", destDb: dest, ...fx() }),
    );
    expect(r).toEqual({ ok: true });
    expect(opens.map((o) => path.basename(o.file))).toEqual([
      expect.stringMatching(/^fork-[0-9a-f]{12}\.db$/),
      "dest.db",
    ]);
    expect(waits).toEqual([]);
  });

  it("a task store another process holds refuses the fork at once, with nothing written", async () => {
    const { src, dest } = stores();
    await hold(dest);
    const { r, waits } = await sqliteOpensDuring(() =>
      forkSessionByCopy({ sourceDb: src, sessionId: "s1", destDb: dest, ...fx() }),
    );
    expect(r).toEqual({ ok: false, reason: "fork_failed" });
    expect(waits).toEqual([]);
    for (const k of kids.splice(0)) k.kill("SIGKILL");
    const d = new Database(dest, { readonly: true });
    expect(d.prepare("select count(*) as n from sessions").get()).toEqual({ n: 0 });
    d.close();
    expect(fs.readdirSync(path.join(tmp, "snap"))).toEqual([]);
  });
});
