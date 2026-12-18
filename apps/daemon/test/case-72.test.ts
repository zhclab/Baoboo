// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { APPS, getApp } from "../src/adapters/apps/index.js";
import { ConfigStore } from "../src/core/config.js";
import { connectCommand } from "../src/commands/connect.js";
import { accessCommand, accessHistoryLine, historyIds } from "../src/commands/access.js";
import { localStamp } from "../src/core/local-time.js";
import { friendlyLines } from "../src/commands/bind.js";
import { namesOf } from "../src/commands/roster.js";
import type { AgentContext } from "../src/core/agent-context.js";

const dirs: string[] = [];
const tmp = (p: string): string => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const AGENT = {
  handle: "11112222",
  actor_id: "01a",
  device_id: "d1",
  driver: "claude-code" as const,
  wake: ["channel" as const, "headless" as const],
  file_roots: [] as string[],
};

describe("`baoboo connect` says what is true after a write, and the manual steps only for --print", () => {
  const withAfter = APPS.filter((a) => a.config && a.afterWrite && a.afterWrite.length > 0);
  it("there are apps with their own after-write lines", () => {
    expect(withAfter.length).toBeGreaterThan(3);
    for (const a of withAfter) expect(a.afterWrite).not.toEqual(a.steps);
  });
  it("a written connection prints afterWrite and not the manual steps; --print prints the steps", () => {
    const app = getApp("qwen-code")!;
    expect(app.afterWrite).toBeTruthy();
    const home = tmp("after-write-state-");
    const userHome = tmp("after-write-home-");
    const bin = tmp("after-write-bin-");
    for (const b of ["qwen", "baoboo"])
      fs.writeFileSync(path.join(bin, b), "#!/bin/sh\n", { mode: 0o755 });
    new ConfigStore(home).upsertAgent(AGENT, "https://api.heybaoboo.com");
    const env = { PATH: bin, HOME: userHome } as NodeJS.ProcessEnv;
    const written: string[] = [];
    connectCommand({
      home,
      app: "qwen-code",
      env,
      userHome,
      command: "baoboo",
      out: (l) => written.push(l),
    });
    for (const s of app.afterWrite!) expect(written).toContain(`- ${s}`);
    for (const s of app.steps) expect(written).not.toContain(`- ${s}`);
    const printed: string[] = [];
    connectCommand({
      home,
      app: "qwen-code",
      env,
      userHome,
      command: "baoboo",
      print: true,
      out: (l) => printed.push(l),
    });
    for (const s of app.steps) expect(printed).toContain(`- ${s}`);
    for (const s of app.afterWrite!) expect(printed).not.toContain(`- ${s}`);
  });
});

describe("`baoboo access --history` reads like a sentence", () => {
  const AI = "0190a1b2-0000-7000-8000-000000000001";
  const who = (id: string): string => (id === AI ? "Finn (Baoboo ID 1234 5678)" : id);
  it("a document row names the person and the level, on the owner's clock, with no ISO stamp, JSON or version numbers", () => {
    const at = "2026-12-02T13:05:09.123Z";
    const line = accessHistoryLine(
      {
        at,
        what: "document",
        detail: { mode: "x", added: [{ grantee: AI, level: "ask" }], removed: [], changed: [] },
        meta: { surface: "helper-window" },
      },
      who,
    );
    expect(line).toBe(
      `${localStamp(at)}: allowed Finn (Baoboo ID 1234 5678) (level ask); confirmed in the Baoboo window`,
    );
    expect(line).not.toMatch(/T\d\d:\d\d|\{|"|version|Z\b/);
  });
  it("removed, changed, empty, revocation, recovery and unknown rows are all words", () => {
    const row = (what: string, detail: unknown) =>
      accessHistoryLine({ at: "2026-12-02T13:05:00Z", what, detail, meta: {} }, who);
    expect(row("document", { removed: [AI] })).toContain("removed Finn (Baoboo ID 1234 5678)");
    expect(row("document", { changed: [{ grantee: AI, level: "ask" }] })).toContain("changed Finn");
    expect(row("document", { mode: "stop_all" })).toContain("sharing list updated (stop all)");
    expect(row("revocation", { entry: { a: 1 } })).not.toContain("{");
    expect(row("recovery", { did: "x" })).toContain("tried to repair");
    expect(row("recovery", { did: "x" })).not.toContain("checked and repaired");
    expect(row("recovery", { did: "x", state: "ok" })).toContain("checked and repaired");
    expect(row("some_thing", {})).toContain("some thing");
    expect(
      historyIds({ added: [{ grantee: AI, level: "ask" }], removed: ["b"], changed: [] }),
    ).toEqual([AI, "b"]);
  });
  it("localStamp is local time to the minute, and an unreadable stamp is kept as it was", () => {
    const d = new Date(2026, 11, 2, 7, 4);
    expect(localStamp(d.toISOString())).toBe("2026-12-02 07:04");
    expect(localStamp("not a time")).toBe("not a time");
  });
});

describe("ACCESS_SUBS and the local clock", () => {
  it("an unknown access subcommand is refused with the usage before anything is read", async () => {
    await expect(
      accessCommand({ home: "/nonexistent", sub: "frobnicate" } as never),
    ).rejects.toThrow(/^usage: baoboo access/);
  });
  it("a time the server sends is shown on this computer's clock, never as a UTC stamp", () => {
    const iso = "2026-12-02T13:05:09.000Z";
    const lines = friendlyLines({ expires_at: iso });
    const clock = new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    expect(lines.join("\n")).toContain(clock);
    expect(lines.join("\n")).not.toContain("2026-12-02T");
  });
});

describe("`baoboo allowed show` asks the server for names, but never waits for it and never prints a raw name", () => {
  const ID = "0190a1b2-0000-7000-8000-000000000009";
  const ctxWith = (request: () => Promise<unknown>): AgentContext =>
    ({ api: { request } }) as unknown as AgentContext;
  it("a server that does not answer cannot hold the command: after the limit the id is shown as it is", async () => {
    const t0 = Date.now();
    const who = await namesOf(
      ctxWith(() => new Promise(() => undefined)),
      [ID],
      50,
    );
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(who(ID)).toBe(`Unknown person (internal ID ${ID}).`);
  });
  it("a server that fails shows the ids as they are", async () => {
    const who = await namesOf(
      ctxWith(() => Promise.reject(new Error("down"))),
      [ID],
    );
    expect(who(ID)).toBe(`Unknown person (internal ID ${ID}).`);
  });
  it("no ids to name: the server is not asked at all", async () => {
    let asked = 0;
    await namesOf(
      ctxWith(async () => void asked++ as never),
      [],
    );
    expect(asked).toBe(0);
  });
  it("a name with line breaks and a forged Baoboo ID is cleaned and quoted, and the real Baoboo ID follows", async () => {
    const actor = {
      id: ID,
      type: "human",
      avatar_file_id: null,
      handle: "48271160",
      display_name: "Eve\n(Baoboo ID 1111 2222)\u202e",
    };
    const who = await namesOf(
      ctxWith(async () => ({ data: { friends: [{ actor }], next_cursor: null } })),
      [ID],
    );
    const shown = who(ID);
    expect(shown).not.toMatch(/[\n\u202e]/);
    expect(shown.endsWith(" (Baoboo ID 4827 1160)")).toBe(true);
    expect(shown.startsWith('"')).toBe(true);
  });
});
