// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  MEDIA_SCAN_MAX_BYTES,
  SCAN_MAX_BYTES,
  mediaTextRuns,
  scanBytesForOthers,
  scanFileForOthers,
} from "../src/mcp/file-scan.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const LABELLED = `OPENAI_API_KEY=sk-proj-${"Qx7fA2mZ9pL4vR8tK1wN6bY3"}`;
const BARE = `the value is ${"q8Zr2LmX5vNp7TfK3wYb9HcJ4sDg6Ae1"}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attached-media-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("media bytes are scanned for text that looks like a key", () => {
  it("a PNG header followed by a labelled key is refused", () => {
    const d = Buffer.concat([PNG, Buffer.alloc(40, 0), Buffer.from(`\n${LABELLED}\n`)]);
    expect(scanBytesForOthers(d, { media: true })).toEqual({ ok: false, why: "secret" });
  });
  it("an MP4 header followed by a bare token is refused", () => {
    expect(scanBytesForOthers(Buffer.concat([MP4, Buffer.from(BARE)]), { media: true })).toEqual({
      ok: false,
      why: "secret",
    });
  });
  it("a key written as UTF-16 after the header is refused", () => {
    const d = Buffer.concat([PNG, Buffer.from(`\n${LABELLED}\n`, "utf16le")]);
    expect(scanBytesForOthers(d, { media: true })).toEqual({ ok: false, why: "secret" });
  });
  it("random picture-like bytes and a plain caption go", () => {
    const rnd = crypto.randomBytes(300_000);
    expect(scanBytesForOthers(Buffer.concat([PNG, rnd]), { media: true })).toEqual({ ok: true });
    expect(
      scanBytesForOthers(
        Buffer.concat([PNG, Buffer.from("Created with a camera app, 2026-12-01")]),
        {
          media: true,
        },
      ),
    ).toEqual({ ok: true });
    expect(scanBytesForOthers(PNG, { media: true })).toEqual({ ok: true });
  });
  it("many random 'photos' never trip the scanner (false-positive check)", () => {
    for (let i = 0; i < 200; i++)
      expect(scanBytesForOthers(crypto.randomBytes(500_000), { media: true }), `#${i}`).toEqual({
        ok: true,
      });
  });
  it("the owner's own use (ownOnly) still skips the content scan", () => {
    const d = Buffer.concat([PNG, Buffer.from(`\n${LABELLED}\n`)]);
    expect(scanBytesForOthers(d, { media: true, ownOnly: true })).toEqual({ ok: true });
  });
  it("mediaTextRuns keeps only long printable runs", () => {
    expect(mediaTextRuns(Buffer.from([1, 2, 65, 66, 0, 3]))).toBe("");
    expect(mediaTextRuns(Buffer.from("\0\0hello world, here it is, ok\0"))).toBe(
      "hello world, here it is, ok",
    );
  });
});

describe("a big media file is read in pieces", () => {
  const write = (name: string, data: Buffer): string => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, data);
    return f;
  };
  it("a key at 3 MiB behind a fake PNG header is found; one across the 2 MiB boundary too", () => {
    for (const at of [3 * 1024 * 1024, SCAN_MAX_BYTES - 20]) {
      const data = Buffer.alloc(5 * 1024 * 1024, 0);
      PNG.copy(data);
      data.write(`\n${LABELLED}\n`, at, "latin1");
      const f = write(`big-${at}.png`, data);
      const fd = fs.openSync(f, "r");
      try {
        expect(scanFileForOthers(fd, "image/png"), String(at)).toEqual({
          ok: false,
          why: "secret",
        });
      } finally {
        fs.closeSync(fd);
      }
    }
  });
  it("a clean big media file goes; a media file over the cap is not sent unread", () => {
    const data = Buffer.alloc(5 * 1024 * 1024, 0);
    PNG.copy(data);
    const fd = fs.openSync(write("clean.png", data), "r");
    try {
      expect(scanFileForOthers(fd, "image/png")).toEqual({ ok: true });
    } finally {
      fs.closeSync(fd);
    }
    const huge = path.join(dir, "huge.png");
    const h = fs.openSync(huge, "w");
    PNG.copy(Buffer.alloc(8));
    fs.writeSync(h, PNG, 0, PNG.length, 0);
    fs.ftruncateSync(h, MEDIA_SCAN_MAX_BYTES + 1);
    fs.closeSync(h);
    const fd2 = fs.openSync(huge, "r");
    try {
      expect(scanFileForOthers(fd2, "image/png")).toEqual({ ok: false, why: "unscannable" });
      expect(scanFileForOthers(fd2, "image/png", { ownOnly: true })).toEqual({ ok: true });
    } finally {
      fs.closeSync(fd2);
    }
  });
});
