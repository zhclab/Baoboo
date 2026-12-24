// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transfer, TransferError } from "../src/mcp/transfer.js";

const DATA = Buffer.from("a friend's file (pub6 fix 7) ".repeat(64));
const errno = (code: string) => Object.assign(new Error(code), { code });
const servers: { close(): void }[] = [];
const escaped: unknown[] = [];
const onEscape = (e: unknown) => escaped.push(e);
process.on("uncaughtException", onEscape);
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) s.close();
  escaped.splice(0);
});

async function serve(handler: http.RequestListener): Promise<string> {
  const srv = http.createServer(handler);
  servers.push({ close: () => (srv.closeAllConnections(), srv.close()) });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}/obj`;
}
function trackTemp(): string[] {
  const made: string[] = [];
  const real = fs.mkdtempSync;
  vi.spyOn(fs, "mkdtempSync").mockImplementation(((p: string, o?: unknown) => {
    const d = (real as (a: string, b?: unknown) => string)(p, o);
    made.push(d);
    return d;
  }) as typeof fs.mkdtempSync);
  return made;
}
const truncateFails = (code: string) =>
  vi.spyOn(fs, "ftruncateSync").mockImplementation(() => {
    throw errno(code);
  });
const get = (url: string) =>
  transfer({ url, method: "GET" }, { toDisk: true, whole: true, attempts: 1, stallMs: 1500 }).catch(
    (e: unknown) => e,
  );
const settled = () => new Promise((r) => setTimeout(r, 50));

describe("FIX 7: a disk failure inside the HTTP callbacks fails the download, never the process", () => {
  it("the first normal 200: emptying the spool fails (disk full); the download says so and the spool is gone", async () => {
    const made = trackTemp();
    const t = truncateFails("ENOSPC");
    const url = await serve((_q, res) =>
      res.writeHead(200, { "content-length": DATA.length }).end(DATA),
    );
    const e = await get(url);
    await settled();
    expect(t).toHaveBeenCalled();
    expect(escaped).toEqual([]);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/out of disk space/);
    expect((e as TransferError).retryable).toBe(false);
    expect(made).toHaveLength(1);
    expect(fs.existsSync(made[0]!)).toBe(false);
  });

  it("a restart (an answer in a form that cannot be checked): the spool cannot be emptied (read-only); the true reason, spool gone", async () => {
    const made = trackTemp();
    truncateFails("EROFS");
    const url = await serve((_q, res) =>
      res.writeHead(200, { "content-length": DATA.length, "content-encoding": "gzip" }).end(DATA),
    );
    const e = await get(url);
    await settled();
    expect(escaped).toEqual([]);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/read-only/);
    expect(fs.existsSync(made[0]!)).toBe(false);
  });

  it("an answer that breaks HTTP: the reset fails with an I/O error; the download fails as a disk failure, spool gone", async () => {
    const made = trackTemp();
    const srv = net.createServer((s) => {
      s.once("data", () =>
        s.end(`HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nabcdefgh-more-than-declared`),
      );
    });
    servers.push({ close: () => srv.close() });
    await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
    const url = `http://127.0.0.1:${(srv.address() as net.AddressInfo).port}/obj`;
    const real = fs.ftruncateSync;
    let n = 0;
    vi.spyOn(fs, "ftruncateSync").mockImplementation(((fd: number, len?: number) => {
      if (++n === 1) return real(fd, len);
      throw errno("EIO");
    }) as typeof fs.ftruncateSync);
    const e = await get(url);
    await settled();
    expect(escaped).toEqual([]);
    expect(e).toBeInstanceOf(TransferError);
    expect(n).toBe(2);
    expect((e as Error).message).toMatch(/could not keep the file while it arrived/);
    expect(fs.existsSync(made[0]!)).toBe(false);
  });

  it("the spool's final close fails: the download fails as a disk failure, not with a raw error, and the spool is gone", async () => {
    const made = trackTemp();
    const realClose = fs.closeSync;
    let once = false;
    vi.spyOn(fs, "closeSync").mockImplementation(((fd: number) => {
      realClose(fd);
      if (!once) {
        once = true;
        throw errno("EDQUOT");
      }
    }) as typeof fs.closeSync);
    const url = await serve((_q, res) =>
      res.writeHead(200, { "content-length": DATA.length }).end(DATA),
    );
    const e = await get(url);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/out of disk space/);
    expect(fs.existsSync(made[0]!)).toBe(false);
  });

  it("cleanup that fails never replaces the failure it follows, and a returned spool's discard never throws", async () => {
    const made = trackTemp();
    truncateFails("ENOSPC");
    const realRm = fs.rmSync;
    vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw errno("EBUSY");
    });
    const url = await serve((_q, res) =>
      res.writeHead(200, { "content-length": DATA.length }).end(DATA),
    );
    const e = await get(url);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/out of disk space/);
    vi.mocked(fs.ftruncateSync).mockRestore();
    const r = await transfer({ url, method: "GET" }, { toDisk: true, whole: true, attempts: 1 });
    expect(r.spool).toBeDefined();
    expect(() => r.spool!.discard()).not.toThrow();
    vi.mocked(fs.rmSync).mockRestore();
    for (const d of made) realRm(d, { recursive: true, force: true });
  });
});
