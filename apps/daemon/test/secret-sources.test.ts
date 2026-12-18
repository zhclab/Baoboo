// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOwnSecrets,
  ownSecretCount,
  ownSecretSpans,
  ownSecretInBytes,
} from "../src/core/own-secrets.js";
import { loadOwnSecrets } from "../src/core/own-secrets-load.js";
import { scanForOthers } from "../src/tasks/secret-unlabelled.js";
import { SCAN_MAX_BYTES, scanBytesForOthers, scanFileForOthers } from "../src/mcp/file-scan.js";
import { connectRunner, runnerTokenFile } from "../src/core/runner-sock.js";
import { generateDeviceKey, loadDeviceKey, saveDeviceKey } from "../src/core/keys.js";
import { Store } from "../src/core/store.js";
import { SandboxRecords } from "../src/tasks/sandbox-task.js";
import { BindStore } from "../src/session-bind/bind-store.js";
import { guardBoundSend } from "../src/session-bind/guard.js";
import { approvalKeyPublic } from "../src/core/migrate/steps/approver.js";
import { sessionPeerToken } from "../src/session-bind/claude-host.js";

let home: string;
beforeEach(() => {
  clearOwnSecrets();
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "secret-sources-")));
});
afterEach(() => {
  clearOwnSecrets();
  fs.rmSync(home, { recursive: true, force: true });
});

const hex64 = (): string => crypto.randomBytes(32).toString("hex");
const pemBody = (file: string): string =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("-----"))
    .join("");

describe("review F-A: a token this process only read is known too", () => {
  it("a bare 64-hex token nobody registered passes the wide scanner (the gap the loader closes)", () => {
    const tok = hex64();
    expect(scanForOthers(`see ${tok} here`).hit).toBe(false);
    expect(scanBytesForOthers(Buffer.from(`see ${tok} here\n`)).ok).toBe(true);
  });

  it("a fresh process loads runner.token and every AI's device key at start; text and files with them are caught", () => {
    const tok = hex64();
    fs.writeFileSync(runnerTokenFile(home), tok, { mode: 0o600 });
    const keyFile = path.join(home, "agents", "0193a5c2-7b1e-7000-8000-00000000d001", "device.key");
    saveDeviceKey(keyFile, generateDeviceKey().privateKey);
    const body = pemBody(keyFile);
    expect(ownSecretCount()).toBe(0);
    loadOwnSecrets(home);
    expect(scanForOthers(`see ${tok} here`).hit).toBe(true);
    expect(scanBytesForOthers(Buffer.from(`see ${tok} here\n`))).toEqual({
      ok: false,
      why: "secret",
    });
    expect(ownSecretSpans(`key ${body} end`).length).toBeGreaterThan(0);
    expect(scanBytesForOthers(fs.readFileSync(keyFile))).toEqual({ ok: false, why: "secret" });
  });

  it("a home with nothing in it loads nothing and does not throw", () => {
    expect(() => loadOwnSecrets(home)).not.toThrow();
    expect(() => loadOwnSecrets(path.join(home, "missing"))).not.toThrow();
    expect(ownSecretCount()).toBe(0);
  });

  it("connecting to the background program registers the token it read", async () => {
    const tok = hex64();
    fs.writeFileSync(runnerTokenFile(home), tok, { mode: 0o600 });
    const r = await connectRunner(home, { sockPath: path.join(home, "none.sock"), timeoutMs: 200 });
    expect(r.ok).toBe(false);
    expect(scanForOthers(tok).hit).toBe(true);
  });

  it("loading an AI's device key registers it", () => {
    const keyFile = path.join(home, "device.key");
    saveDeviceKey(keyFile, generateDeviceKey().privateKey);
    const body = pemBody(keyFile);
    expect(ownSecretSpans(body)).toEqual([]);
    loadDeviceKey(keyFile);
    expect(ownSecretSpans(body).length).toBeGreaterThan(0);
  });

  it("a Sandbox copy's owner token kept from an earlier start is known once its row is read", () => {
    const store = new Store(path.join(home, "s.db"));
    try {
      const tok = hex64();
      const rec = new SandboxRecords(store);
      rec.beginCopy({
        fork_key: "fk1",
        copy_key: "ck1",
        owner_token: tok,
        native_child_id: "",
        conversation_id: "c1",
        grants_json: "[]",
        created_at: 1,
        last_used_at: 1,
      });
      clearOwnSecrets();
      expect(scanForOthers(tok).hit).toBe(false);
      new SandboxRecords(store).copyByKey("ck1");
      expect(scanForOthers(tok).hit).toBe(true);
      clearOwnSecrets();
      new SandboxRecords(store).copy("fk1");
      expect(scanForOthers(tok).hit).toBe(true);
      clearOwnSecrets();
      new SandboxRecords(store).kept();
      expect(scanForOthers(tok).hit).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe("the other keys Baoboo reads from disk", () => {
  const approvalKey = (): string => {
    const der = crypto
      .generateKeyPairSync("ed25519")
      .privateKey.export({ format: "der", type: "pkcs8" });
    return JSON.stringify({ alg: "ed25519", pkcs8: Buffer.from(der).toString("base64url"), v: 1 });
  };
  const pkcs8 = (text: string): string => (JSON.parse(text) as { pkcs8: string }).pkcs8;

  it("an AI's approval key is loaded at start and known once read", () => {
    const dir = path.join(home, "agents", "0193a5c2-7b1e-7000-8000-00000000d002");
    fs.mkdirSync(dir, { recursive: true });
    const text = approvalKey();
    fs.writeFileSync(path.join(dir, "approval.key"), text, { mode: 0o600 });
    const own = (): boolean => !scanBytesForOthers(Buffer.from(text), { ownOnly: true }).ok;
    expect(own()).toBe(false);
    loadOwnSecrets(home);
    expect(own()).toBe(true);
    expect(ownSecretSpans(`k ${pkcs8(text)} k`).length).toBeGreaterThan(0);
    clearOwnSecrets();
    expect(typeof approvalKeyPublic(dir)).toBe("string");
    expect(own()).toBe(true);
  });

  it("a Claude Code session's inbox token is known once read", () => {
    const tok = hex64();
    fs.mkdirSync(path.join(home, "sessions"));
    fs.writeFileSync(
      path.join(home, "sessions", "4242.ab12ab12.key"),
      JSON.stringify({ peerToken: tok }),
    );
    expect(scanForOthers(`see ${tok} here`).hit).toBe(false);
    expect(sessionPeerToken(home, 4242)).toBe(tok);
    expect(scanForOthers(`see ${tok} here`).hit).toBe(true);
    expect(sessionPeerToken(home, 4243)).toBeUndefined();
  });
});

describe("low: large files and UTF-16", () => {
  it("a long token straddling the piece boundary of a large file is found", () => {
    const tok = `${hex64()}${hex64()}${hex64()}${hex64()}${hex64()}`;
    loadToken(tok);
    const f = path.join(home, "big.bin");
    const data = Buffer.alloc(SCAN_MAX_BYTES + 4096, 0x61);
    data.write(tok, SCAN_MAX_BYTES - 100, "latin1");
    fs.writeFileSync(f, data);
    const fd = fs.openSync(f, "r");
    try {
      expect(scanFileForOthers(fd, "application/octet-stream", { ownOnly: true })).toEqual({
        ok: false,
        why: "secret",
      });
    } finally {
      fs.closeSync(fd);
    }
  });

  it("a token saved as UTF-16 (either byte order) is found", () => {
    const tok = hex64();
    loadToken(tok);
    const le = Buffer.from(`note ${tok}\n`, "utf16le");
    const be = Buffer.from(le).swap16();
    expect(ownSecretInBytes(le)).toBe(true);
    expect(ownSecretInBytes(be)).toBe(true);
    expect(scanBytesForOthers(le, { ownOnly: true })).toEqual({ ok: false, why: "secret" });
    expect(scanBytesForOthers(be, { media: true })).toEqual({ ok: false, why: "secret" });
    expect(ownSecretInBytes(Buffer.from("nothing here at all", "utf16le"))).toBe(false);
  });
});

describe("a hold for what a file holds says so", () => {
  const C1 = "0193a5c2-7b1e-7000-8000-0000000c0001";
  it("the AI is told the file may hold a key, not to choose an allowed project file", () => {
    const wd = path.join(home, "project");
    fs.mkdirSync(wd);
    fs.writeFileSync(
      path.join(wd, "notes.txt"),
      `OPENAI_API_KEY=sk-proj-${"Qx7fA2mZ9pL4vR8tK1wN6bY3"}\n`,
    );
    fs.writeFileSync(path.join(wd, "bundle.zip"), Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 1]));
    fs.writeFileSync(path.join(wd, ".env"), "A=1\n");
    const store = new Store(path.join(home, "s.db"));
    try {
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
      const rt = { store, tracker: { current: () => ({ wake: { id: "w1" } }) } } as never;
      const said = (f: string): string => {
        try {
          guardBoundSend(rt, { chatId: C1, text: "hi", filePath: path.join(wd, f) }, {});
        } catch (e) {
          return (e as Error).message;
        }
        return "";
      };
      const secret = said("notes.txt");
      const unscannable = said("bundle.zip");
      const named = said(".env");
      for (const m of [secret, unscannable]) {
        expect(m).toMatch(/saved for the owner/);
        expect(m).not.toMatch(/Choose an allowed project file/);
        for (const s of m.split(/(?<=\.)\s+/)) expect(s.length).toBeLessThanOrEqual(120);
      }
      expect(secret).toMatch(/may hold a key or password/);
      expect(unscannable).toMatch(/can't check this kind of file/);
      expect(named).toMatch(/Choose an allowed project file/);
    } finally {
      store.close();
    }
  });
});

function loadToken(tok: string): void {
  fs.writeFileSync(runnerTokenFile(home), tok, { mode: 0o600 });
  loadOwnSecrets(home);
}
