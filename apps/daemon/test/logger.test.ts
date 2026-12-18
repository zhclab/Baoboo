// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileLogger, redactForLog } from "../src/core/logger.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-log-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("#5: daemon logs carry no secrets and no content", () => {
  it("a secret is redacted at any depth, content fields keep only their length", () => {
    const file = path.join(dir, "mcp.log");
    const log = fileLogger(file);
    log.warn("server error frame", {
      frame: { error: { code: "x", details: { pairing_token: "PT-SECRET-1" } } },
      list: [{ authorization: "Bearer AUTH-SECRET-2" }],
      wake_id: "w1",
      tail: "the friend wrote: MESSAGE-TEXT-3",
      text: "MESSAGE-TEXT-4",
    });
    const line = fs.readFileSync(file, "utf8");
    for (const s of ["PT-SECRET-1", "AUTH-SECRET-2", "MESSAGE-TEXT-3", "MESSAGE-TEXT-4"])
      expect(line).not.toContain(s);
    expect(line).toContain('"wake_id":"w1"');
    expect(line).toContain('"code":"x"');
    expect(line).toContain("[32 chars, not logged]");
    expect((fs.statSync(file).mode & 0o777).toString(8)).toBe("600");
  });

  it("redactForLog leaves plain values alone and stops at a depth limit", () => {
    expect(redactForLog({ a: 1, b: "x", c: [1, 2] })).toEqual({ a: 1, b: "x", c: [1, 2] });
    let deep: Record<string, unknown> = { token: "T" };
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(() => JSON.stringify(redactForLog(deep))).not.toThrow();
  });

  it("a log past its size limit becomes <file>.1 and a new file starts: at most two files", () => {
    const file = path.join(dir, "mcp.log");
    const log = fileLogger(file, { maxBytes: 2000 });
    for (let i = 0; i < 2000; i++) log.info("line", { i });
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(["mcp.log", "mcp.log.1"]);
    for (const f of files)
      expect(fs.statSync(path.join(dir, f)).size).toBeLessThan(2000 + 200 * 100);
    expect(fs.readFileSync(file, "utf8")).toContain('"i":1999');
  });

  it("sweep: no log call in the daemon writes a CLI's stderr or stdout text", () => {
    const src = path.resolve(__dirname, "../src");
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith(".ts"))
          fs.readFileSync(p, "utf8")
            .split("\n")
            .forEach((l, i) => {
              if (
                /\blog\??\.(debug|info|warn|error)\(.*\b(stderr|stdout|stderrTail)\.slice\(/.test(l)
              )
                hits.push(`${path.relative(src, p)}:${i + 1}`);
            });
      }
    };
    walk(src);
    expect(hits).toEqual([]);
  });
});
