// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listProjectFolder } from "../src/tasks/list-folder.js";
import {
  TaskReplyHost,
  TASK_LIST_TOOL_FULL,
  TASK_REPLY_TOOL_FULL,
} from "../src/tasks/reply-mcp.js";
import { askSettings } from "../src/tasks/ask-claude.js";

let root: string;
let outside: string;
beforeAll(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bb-list-"));
  root = path.join(base, "project");
  outside = path.join(base, "elsewhere");
  for (const d of ["src", "docs", ".git", "config/credentials", "dist"])
    fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, "README.md"), "hello");
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=x");
  fs.writeFileSync(path.join(root, "password-reset.ts"), "export {}");
  fs.writeFileSync(path.join(root, "src", "index.ts"), "x".repeat(1234));
  fs.writeFileSync(path.join(root, "src", "secrets.pem"), "KEY");
  fs.writeFileSync(path.join(root, ".git", "config"), "url = https://tok@example");
  fs.writeFileSync(path.join(root, "config", "credentials", "production.yml.enc"), "enc");
  fs.writeFileSync(path.join(outside, "private.txt"), "nope");
  fs.symlinkSync(outside, path.join(root, "escape"));
  fs.symlinkSync(path.join(outside, "private.txt"), path.join(root, "link.txt"));
  const old = new Date("2026-01-02T03:04:00Z");
  fs.utimesSync(path.join(root, "README.md"), old, old);
});
afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

const text = async (rel?: unknown): Promise<string> => {
  const r = await listProjectFolder(root, rel);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.ok ? r.text : "";
};

describe("folder listing for a friend's Ask turn", () => {
  it("names the top-level folders and files, with kind, size and date", async () => {
    const t = await text(".");
    expect(t).toMatch(/^src\/ {2}folder /m);
    expect(t).toMatch(/^docs\/ {2}folder /m);
    expect(t).toMatch(/^dist\/ {2}folder /m);
    expect(t).toMatch(/^README\.md {2}file {2}5 bytes {2}2026-01-02 0304 UTC/m);
    expect(t).toContain("password-reset.ts");
  });
  it("an empty path is the top folder, a subfolder gives sizes", async () => {
    expect(await text(undefined)).toContain("src/");
    expect(await text("src")).toMatch(/index\.ts {2}file {2}1234 bytes/);
  });
  it("leaves out secret files and folders, .git, and anything that leaves the project", async () => {
    const top = await text(".");
    for (const hidden of [".env", ".git"]) expect(top).not.toContain(hidden);
    expect(top).toMatch(/^escape {2}link$/m);
    expect(top).toMatch(/^link\.txt {2}link$/m);
    expect(top).not.toMatch(/private|elsewhere|nope/);
    expect(await text("src")).not.toContain("secrets.pem");
    expect(top).not.toMatch(/^credentials/m);
    expect(await text("config")).not.toContain("credentials");
  });
  it("refuses a secret folder, .git, a path outside the project and an absolute path", async () => {
    for (const p of [
      ".git",
      ".git/",
      "config/credentials",
      "../elsewhere",
      "src/../../elsewhere",
      "escape",
      outside,
      "/etc",
    ]) {
      const r = await listProjectFolder(root, p);
      expect(r.ok, p).toBe(false);
    }
    expect((await listProjectFolder(root, 7)).ok).toBe(false);
    expect((await listProjectFolder(root, "README.md")).ok).toBe(false);
    expect((await listProjectFolder(root, "nope")).ok).toBe(false);
  });
  it("caps a big folder and says how many are not shown", async () => {
    const big = path.join(root, "big");
    fs.mkdirSync(big);
    for (let i = 0; i < 230; i++) fs.writeFileSync(path.join(big, `f${i}.txt`), "");
    const t = await text("big");
    expect(t).toContain("230 entries");
    expect(t).toContain("30 more entries are not shown");
  });
});

describe("the tool on the task's own server", () => {
  it("is offered, and answered, only when the run may list; the secret file stays out", async () => {
    const host = new TaskReplyHost();
    await host.start();
    const post = async () => ({ ok: true as const, messageId: null });
    const call = async (tok: string, body: unknown) => {
      const res = await fetch(host.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${tok}`,
        },
        body: JSON.stringify(body),
      });
      return (await res.json()) as {
        result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean };
      };
    };
    const withList = host.register({ post, listFolder: (p) => listProjectFolder(root, p) });
    const without = host.register({ post });
    const names = async (tok: string) =>
      (await call(tok, { jsonrpc: "2.0", id: 1, method: "tools/list" })).result?.tools?.map(
        (t) => t.name,
      );
    expect(await names(withList.token)).toEqual(["list_folder", "reply"]);
    expect(await names(without.token)).toEqual(["reply"]);
    const ok = await call(withList.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "list_folder", arguments: { path: "." } },
    });
    expect(ok.result?.content?.[0]?.text).toContain("src/");
    expect(ok.result?.content?.[0]?.text).not.toContain(".env");
    const bad = await call(withList.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_folder", arguments: { path: ".git" } },
    });
    expect(bad.result?.isError).toBe(true);
    const none = await call(without.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "list_folder", arguments: {} },
    });
    expect(none.result?.isError).toBe(true);
    await host.stop();
  });
  it("the friend's settings allow the reply tool and the listing, and nothing else", () => {
    const s = JSON.parse(askSettings()) as { permissions: { allow: string[] } };
    expect(s.permissions.allow).toEqual([TASK_REPLY_TOOL_FULL, TASK_LIST_TOOL_FULL]);
  });
});
