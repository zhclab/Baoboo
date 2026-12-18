// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../src/core/store.js";
import { type VerifiedFile, type WalkStep } from "../src/core/path-identity.js";
import { OTHERS_FILE_REFUSED, othersFileRefusal } from "../src/mcp/others-file.js";
import { BindStore } from "../src/session-bind/bind-store.js";
import { guardBoundSend } from "../src/session-bind/guard.js";

const C1 = "0193a5c2-7b1e-7000-8000-0000000c0001";
const SECRET = [
  ".git/config",
  ".git/HEAD",
  ".git/refs/heads/main",
  "sub/.git/config",
  ".env",
  "token.json",
];
const ORDINARY = ["readme.txt", "src/git.ts", "notes/.gitignore", "gitconfig.md"];

function opened(file: string): VerifiedFile {
  const r = fs.realpathSync(file);
  const chain: WalkStep[] = [{ path: "/", name: "/", st: fs.lstatSync("/", { bigint: true }) }];
  let p = "";
  for (const c of r.split("/").filter(Boolean)) {
    p = `${p}/${c}`;
    chain.push({ path: p, name: c, st: fs.lstatSync(p, { bigint: true }) });
  }
  return { fd: -1, path: r, size: 0, close: () => undefined, chain };
}

describe("one secret list for both lanes", () => {
  let base: string;
  let wd: string;
  let store: Store;
  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "secret-lanes-")));
    wd = path.join(base, "project");
    for (const f of [...SECRET, ...ORDINARY]) {
      fs.mkdirSync(path.dirname(path.join(wd, f)), { recursive: true });
      fs.writeFileSync(path.join(wd, f), "plain words\n");
    }
    store = new Store(path.join(base, "s.db"));
    const bs = new BindStore(store);
    bs.insertDelivery({
      wake_id: "w1",
      conversation_id: C1,
      session_id: "S1",
      nonce: "n".repeat(32),
      state: "injected",
      role: "friend",
      chat_id: C1,
      deny_paths: [],
      workdir: wd,
      offset: 0,
      created_at: new Date().toISOString(),
      kind: "live",
    });
    bs.updateDelivery("w1", { injected_at: new Date().toISOString() });
  });
  afterEach(() => {
    store.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  const rt = () => ({ store, tracker: { current: () => ({ wake: { id: "w1" } }) } }) as never;
  const live = (f: string): string => {
    try {
      guardBoundSend(rt(), { chatId: C1, text: "hi", filePath: path.join(wd, f) }, {});
    } catch (e) {
      return (e as Error).message;
    }
    return "";
  };
  const headless = (f: string) =>
    othersFileRefusal(opened(path.join(wd, f)), [path.join(base, "closed")], path.join(base, "ws"));

  it.each(SECRET)("%s: neither lane sends it to the friend", (f) => {
    expect(headless(f)).toBe(OTHERS_FILE_REFUSED);
    const said = live(f);
    expect(said).not.toBe("");
    expect(said).toMatch(/saved for the owner/);
  });
  it.each(ORDINARY)("%s: both lanes send it", (f) => {
    expect(headless(f)).toBeUndefined();
    expect(live(f)).toBe("");
  });
});
