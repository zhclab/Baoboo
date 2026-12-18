// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { transfer, TransferError } from "../src/mcp/transfer.js";

type Mode = "slow" | "stall" | "ok";
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});

async function store(modes: Mode[], size = 0) {
  let n = 0;
  const got: number[] = [];
  const srv = http.createServer((req, res) => {
    const mode = modes[Math.min(n, modes.length - 1)]!;
    n++;
    if (req.method === "PUT") {
      let bytes = 0;
      req.on("data", (c: Buffer) => {
        bytes += c.length;
        if (mode === "slow") {
          req.pause();
          setTimeout(() => req.resume(), 100);
        }
        if (mode === "stall") req.pause();
      });
      req.on("end", () => {
        got.push(bytes);
        res.writeHead(200, { etag: `"e${n}"` }).end();
      });
      return;
    }
    res.writeHead(200, { "content-length": String(size) });
    let sent = 0;
    const tick = () => {
      if (sent >= size) return void res.end();
      const k = Math.min(16 * 1024, size - sent);
      res.write(Buffer.alloc(k, 1));
      sent += k;
      if (mode === "stall" && sent > 0) return;
      setTimeout(tick, mode === "slow" ? 100 : 0);
    };
    tick();
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/obj`;
  return { url, requests: () => n, got };
}

const FAST = { stallMs: 400, partCapMs: 20_000, attempts: 3, retryDelayMs: 10 };

describe("file transfers: bounded on stall, capped, retried, said plainly", () => {
  it("a slow but moving upload passes, although it takes well over the stall bound", async () => {
    const s = await store(["slow"]);
    const opts = { ...FAST, stallMs: 1200 };
    const body = new Uint8Array(3 * 1024 * 1024);
    const t0 = Date.now();
    const r = await transfer({ url: s.url, method: "PUT", body }, opts);
    expect(r.status).toBe(200);
    expect(r.header("etag")).toBe('"e1"');
    expect(s.got).toEqual([body.length]);
    expect(Date.now() - t0).toBeGreaterThan(2 * opts.stallMs);
    expect(s.requests()).toBe(1);
  });

  it("a slow but moving download passes", async () => {
    const s = await store(["slow"], 300 * 1024);
    const r = await transfer({ url: s.url, method: "GET" }, FAST);
    expect(r.body.length).toBe(300 * 1024);
  });

  it("a stalled upload ends within the stall bound for each try, tried 3 times, said as the file store's stall", async () => {
    const s = await store(["stall"]);
    const t0 = Date.now();
    const e = await transfer(
      { url: s.url, method: "PUT", body: new Uint8Array(8 * 1024 * 1024) },
      FAST,
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TransferError);
    expect(s.requests()).toBe(3);
    expect(Date.now() - t0).toBeLessThan(FAST.partCapMs / 2);
    expect((e as Error).message).toMatch(/file store stopped moving data/);
    expect((e as Error).message).not.toMatch(/Baoboo server/i);
  });

  it("a stalled download ends the same way", async () => {
    const s = await store(["stall"], 1024 * 1024);
    const e = await transfer({ url: s.url, method: "GET" }, FAST).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TransferError);
    expect(s.requests()).toBe(3);
  });

  it("a stalled try is tried again, and the next one that moves succeeds", async () => {
    const s = await store(["stall", "ok"]);
    const r = await transfer(
      { url: s.url, method: "PUT", body: new Uint8Array(4 * 1024 * 1024) },
      FAST,
    );
    expect(r.status).toBe(200);
    expect(s.requests()).toBe(2);
  });

  describe("the absolute cap holds for a transfer that keeps moving forever slowly", () => {
    const PENDING = Symbol("still running");
    const turn = () => new Promise<void>((r) => setImmediate(r));
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    function running(p: Promise<unknown>) {
      let ended: unknown = PENDING;
      void p.then(
        (x) => (ended = x),
        (x: unknown) => (ended = x),
      );
      return () => ended;
    }

    async function fedByHand() {
      let arrived = 0;
      const real = http.request;
      vi.spyOn(http, "request").mockImplementation(((
        u: URL,
        o: http.RequestOptions,
        cb: (res: http.IncomingMessage) => void,
      ) =>
        real(u, o, (res) => {
          res.on("data", () => arrived++);
          cb(res);
        })) as unknown as typeof http.request);
      let open: http.ServerResponse | undefined;
      let requests = 0;
      const srv = http.createServer((_req, res) => {
        requests++;
        res.writeHead(200, { "content-length": String(1024 * 1024) });
        res.flushHeaders();
        open = res;
      });
      servers.push(srv);
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
      return {
        url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/obj`,
        requests: () => requests,
        answering: async () => {
          while (!open) await turn();
        },
        piece: async () => {
          const before = arrived;
          open!.write(Buffer.alloc(1024, 1));
          while (arrived === before) await turn();
        },
      };
    }
    const handClock = () =>
      vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: 1_000_000 });
    const pass = async (ms: number) => {
      vi.advanceTimersByTime(ms);
      await turn();
    };

    it("a download that keeps moving is ended by the cap per part, not before and not by the stall bound", async () => {
      const s = await fedByHand();
      handClock();
      const result = running(
        transfer(
          { url: s.url, method: "GET" },
          { stallMs: 400, partCapMs: 2000, attempts: 1, retryDelayMs: 10 },
        ),
      );
      await s.answering();
      for (let i = 0; i < 6; i++) {
        await s.piece();
        await pass(300);
        expect(result()).toBe(PENDING);
      }
      await s.piece();
      await pass(300);
      expect(result()).toBeInstanceOf(TransferError);
      expect((result() as Error).message).toMatch(/did not finish within/);
      expect(s.requests()).toBe(1);
    });

    it("a download that keeps moving is ended by the file's deadline, and nothing is tried again after it", async () => {
      const s = await fedByHand();
      handClock();
      const result = running(
        transfer(
          { url: s.url, method: "GET" },
          {
            stallMs: 400,
            partCapMs: 20_000,
            attempts: 3,
            retryDelayMs: 10,
            fileDeadline: Date.now() + 600,
          },
        ),
      );
      await s.answering();
      for (let i = 0; i < 2; i++) {
        await s.piece();
        await pass(250);
        expect(result()).toBe(PENDING);
      }
      await s.piece();
      await pass(250);
      expect(result()).toBeInstanceOf(TransferError);
      expect((result() as Error).message).toMatch(/the file did not finish/);
      expect(s.requests()).toBe(1);
    });

    it("an upload is held to the same two caps", async () => {
      const s = await store(["stall"]);
      const body = new Uint8Array(4 * 1024 * 1024);
      handClock();
      const longStall = { stallMs: 3_600_000, attempts: 1, retryDelayMs: 10 };
      const part = running(
        transfer({ url: s.url, method: "PUT", body }, { ...longStall, partCapMs: 2000 }),
      );
      await turn();
      await pass(1900);
      expect(part()).toBe(PENDING);
      await pass(1100);
      expect(part()).toBeInstanceOf(TransferError);
      expect((part() as Error).message).toMatch(/did not finish within/);

      const file = running(
        transfer(
          { url: s.url, method: "PUT", body },
          { ...longStall, partCapMs: 20_000, fileDeadline: Date.now() + 2000 },
        ),
      );
      await turn();
      await pass(1900);
      expect(file()).toBe(PENDING);
      await pass(1100);
      expect(file()).toBeInstanceOf(TransferError);
      expect((file() as Error).message).toMatch(/the file did not finish/);
    });
  });

  it("a store that cannot be reached: tried, then said as the file store, not the Baoboo server", async () => {
    const e = await transfer({ url: "http://127.0.0.1:9/obj", method: "GET" }, FAST).catch(
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/file store could not be reached/);
    expect((e as Error).message).not.toMatch(/Baoboo server/i);
  });

  it("the defaults: 30 s without movement, 30 min per part, 6 h per file, 3 tries", async () => {
    const t = await import("../src/mcp/transfer.js");
    expect(t.TRANSFER_DEFAULTS).toEqual({
      stallMs: 30_000,
      partCapMs: 30 * 60_000,
      fileCapMs: 6 * 3600_000,
      attempts: 3,
    });
  });

  async function server(h: http.RequestListener) {
    const srv = http.createServer(h);
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    return { srv, base: `http://127.0.0.1:${(srv.address() as { port: number }).port}` };
  }
  const openConnections = (srv: http.Server) =>
    new Promise<number>((r) => srv.getConnections((_e, n) => r(n)));

  it("a 5xx is tried again; the last answer comes back when every try got one", async () => {
    let n = 0;
    const flaky = await server((req, res) => {
      req.resume();
      res.writeHead(++n === 1 ? 503 : 200).end();
    });
    const ok = await transfer({ url: flaky.base, method: "PUT", body: new Uint8Array(10) }, FAST);
    expect([ok.status, n]).toEqual([200, 2]);
    let m = 0;
    const down = await server((req, res) => {
      req.resume();
      m++;
      res.writeHead(503).end();
    });
    const last = await transfer({ url: down.base, method: "PUT", body: new Uint8Array(10) }, FAST);
    expect([last.status, m]).toEqual([503, 3]);
  });

  it("a store that answers before reading the body leaves no connection open", async () => {
    const s = await server((_req, res) => void res.writeHead(413).end());
    const r = await transfer(
      { url: s.base, method: "PUT", body: new Uint8Array(16 * 1024 * 1024) },
      FAST,
    );
    expect(r.status).toBe(413);
    const t0 = Date.now();
    while ((await openConnections(s.srv)) > 0 && Date.now() - t0 < 2_000)
      await new Promise((x) => setTimeout(x, 20));
    expect(await openConnections(s.srv)).toBe(0);
  });

  it("a store's redirect is followed, for a download and for an upload with its body", async () => {
    const got: number[] = [];
    const s = await server((req, res) => {
      if (req.url === "/from") return void res.writeHead(307, { location: "/to" }).end();
      let n = 0;
      req.on("data", (c: Buffer) => (n += c.length));
      req.on("end", () => {
        got.push(n);
        res.writeHead(200).end("hello");
      });
    });
    const dl = await transfer({ url: `${s.base}/from`, method: "GET" }, FAST);
    expect([dl.status, Buffer.from(dl.body).toString()]).toEqual([200, "hello"]);
    const up = await transfer(
      { url: `${s.base}/from`, method: "PUT", body: new Uint8Array(1234) },
      FAST,
    );
    expect(up.status).toBe(200);
    expect(got.at(-1)).toBe(1234);
  });

  it("redirects are bounded, and never leave https for http or go to another kind of address", async () => {
    const loop = await server((_req, res) => void res.writeHead(302, { location: "/again" }).end());
    await expect(transfer({ url: loop.base, method: "GET" }, FAST)).rejects.toThrow(
      /sent the transfer on too many times/,
    );
    const odd = await server(
      (_req, res) => void res.writeHead(302, { location: "file:///etc/passwd" }).end(),
    );
    await expect(transfer({ url: odd.base, method: "GET" }, FAST)).rejects.toThrow(
      /an address Baoboo does not use/,
    );
    const { redirectAllowed } = await import("../src/mcp/transfer.js");
    expect(redirectAllowed("https://a/x", "http://b/x")).toBe(false);
    expect(redirectAllowed("https://a/x", "https://b/x")).toBe(true);
    expect(redirectAllowed("http://a/x", "https://b/x")).toBe(true);
    expect(redirectAllowed("http://a/x", "http://b/x")).toBe(true);
  });

  it("a download that stalls goes on from where it stopped, on a fresh link for each try", async () => {
    const data = Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => i % 251));
    const ranges: Array<string | undefined> = [];
    const s = await server((req, res) => {
      ranges.push(req.headers.range);
      if (!req.headers.range) {
        res.writeHead(200, { "content-length": String(data.length), etag: '"v1"' });
        return void res.write(data.subarray(0, 100 * 1024));
      }
      expect(req.headers["if-match"]).toBe('"v1"');
      const from = Number(/bytes=(\d+)-/.exec(req.headers.range)![1]);
      res.writeHead(206, {
        "content-range": `bytes ${from}-${data.length - 1}/${data.length}`,
        "content-length": String(data.length - from),
      });
      res.end(data.subarray(from));
    });
    let links = 0;
    const url = async () => `${s.base}/obj?link=${++links}`;
    const r = await transfer({ url, method: "GET" }, FAST);
    expect(Buffer.from(r.body).equals(data)).toBe(true);
    expect(r.status).toBe(200);
    expect(links).toBe(2);
    expect(ranges[0]).toBeUndefined();
    expect(Number(/bytes=(\d+)-/.exec(ranges[1]!)![1])).toBeGreaterThan(0);
  });

  it("a store that ignores the range, or answers the wrong one, never joins two different pieces", async () => {
    const data = Buffer.alloc(200 * 1024, 7);
    let n = 0;
    const ignores = await server((_req, res) => {
      res.writeHead(200, { "content-length": String(data.length) });
      if (++n === 1) return void res.write(data.subarray(0, 50 * 1024));
      res.end(data);
    });
    const a = await transfer({ url: ignores.base, method: "GET" }, FAST);
    expect(a.body.length).toBe(data.length);
    const varied = Buffer.from(Array.from({ length: 200 * 1024 }, (_, i) => i % 251));
    let m = 0;
    const wrong = await server((req, res) => {
      m++;
      if (m === 1) {
        res.writeHead(200, { "content-length": String(varied.length), etag: '"v1"' });
        return void res.write(varied.subarray(0, 50 * 1024));
      }
      if (m === 2) {
        const from = Number(/bytes=(\d+)-/.exec(req.headers.range!)![1]);
        const n = varied.length - from;
        res.writeHead(206, {
          "content-range": `bytes 10-${9 + n}/${varied.length}`,
          "content-length": String(n),
        });
        return void res.end(varied.subarray(10, 10 + n));
      }
      res.writeHead(200, { "content-length": String(varied.length) });
      res.end(varied);
    });
    const b = await transfer({ url: wrong.base, method: "GET" }, FAST);
    expect(Buffer.from(b.body).equals(varied)).toBe(true);
    expect(m).toBe(3);
  });

  it("a whole download has no part cap: only the file's own deadline ends a moving one", async () => {
    const s = await store(["slow"], 300 * 1024);
    const r = await transfer(
      { url: s.url, method: "GET" },
      { ...FAST, partCapMs: 200, whole: true },
    );
    expect(r.body.length).toBe(300 * 1024);
    const file = await transfer(
      { url: s.url, method: "GET" },
      { ...FAST, whole: true, fileDeadline: Date.now() + 200 },
    ).catch((x: unknown) => x);
    expect((file as Error).message).toMatch(/the file did not finish/);
    expect((file as Error).message).not.toMatch(/a part of the file/);
  });

  it("a link that cannot be had is the Baoboo server's own answer, not said as the file store", async () => {
    const boom = new Error("from the server");
    await expect(transfer({ url: () => Promise.reject(boom), method: "GET" }, FAST)).rejects.toBe(
      boom,
    );
  });

  it("a store that keeps sending is stopped at the limit, at once and without another try", async () => {
    let n = 0;
    const s = await server((_req, res) => {
      n++;
      res.writeHead(200);
      const pump = () => {
        while (!res.destroyed && res.write(Buffer.alloc(64 * 1024, 1)));
        if (!res.destroyed) res.once("drain", pump);
      };
      pump();
    });
    const t0 = Date.now();
    const e = await transfer(
      { url: s.base, method: "GET" },
      { ...FAST, maxBytes: 1024 * 1024 },
    ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TransferError);
    expect((e as Error).message).toMatch(/file store sent more data than this file can hold/);
    expect(n).toBe(1);
    expect(Date.now() - t0).toBeLessThan(FAST.partCapMs / 2);
  });

  it("a file declared over the limit is refused before its body is read", async () => {
    const declared = await server((_req, res) => {
      res.writeHead(200, { "content-length": String(10 * 1024 * 1024) });
      res.write("x");
    });
    await expect(
      transfer({ url: declared.base, method: "GET" }, { ...FAST, maxBytes: 1024 }),
    ).rejects.toThrow(/more data than this file can hold/);
  });

  const PAGE = Buffer.alloc(343, 60);

  it("a refusal longer than a small file is that refusal, for a download and an upload", async () => {
    const s = await server((req, res) => {
      req.resume();
      res.writeHead(403, { "content-length": String(PAGE.length) }).end(PAGE);
    });
    const g = await transfer({ url: s.base, method: "GET" }, { ...FAST, maxBytes: 16 });
    expect(g.status).toBe(403);
    const p = await transfer(
      { url: s.base, method: "PUT", body: new Uint8Array(4) },
      { ...FAST, maxBytes: 16 },
    );
    expect(p.status).toBe(403);
  });

  it("a 503 longer than a small file is tried again, and the file then arrives", async () => {
    let n = 0;
    const s = await server((_req, res) => {
      if (++n === 1) return void res.writeHead(503).end(PAGE);
      res.writeHead(200, { "content-length": "16" }).end(Buffer.alloc(16, 1));
    });
    const r = await transfer({ url: s.base, method: "GET" }, { ...FAST, maxBytes: 16 });
    expect([r.status, r.body.length, n]).toEqual([200, 16, 2]);
  });

  it("a redirect with a body longer than a small file is followed", async () => {
    const s = await server((req, res) => {
      if (req.url === "/from") return void res.writeHead(302, { location: "/to" }).end(PAGE);
      res.writeHead(200, { "content-length": "16" }).end(Buffer.alloc(16, 1));
    });
    const r = await transfer({ url: `${s.base}/from`, method: "GET" }, { ...FAST, maxBytes: 16 });
    expect([r.status, r.body.length]).toEqual([200, 16]);
  });

  for (const [what, declared] of [
    ["that never ends", undefined],
    ["that declares a huge size", String(50 * 1024 * 1024 * 1024)],
  ] as const)
    it(`an error page ${what} is cut at its own small limit and still answers with its status`, async () => {
      const { OTHER_ANSWER_MAX_BYTES } = await import("../src/mcp/transfer.js");
      expect(OTHER_ANSWER_MAX_BYTES).toBe(1024 * 1024);
      const s = await server((_req, res) => {
        res.writeHead(403, declared ? { "content-length": declared } : {});
        const pump = () => {
          while (!res.destroyed && res.write(Buffer.alloc(64 * 1024, 1)));
          if (!res.destroyed) res.once("drain", pump);
        };
        pump();
      });
      const t0 = Date.now();
      const r = await transfer({ url: s.base, method: "GET" }, FAST);
      expect(r.status).toBe(403);
      expect(r.body.length).toBeLessThanOrEqual(OTHER_ANSWER_MAX_BYTES);
      expect(Date.now() - t0).toBeLessThan(FAST.partCapMs / 2);
    });

  it("a resumed answer that declares more than the file has left is refused at once", async () => {
    const size = 100 * 1024;
    let n = 0;
    const s = await server((_req, res) => {
      n++;
      if (n === 1) {
        res.writeHead(200, { "content-length": String(size), etag: '"v1"' });
        return void res.write(Buffer.alloc(40 * 1024, 1));
      }
      res.writeHead(206, {
        "content-range": `bytes ${40 * 1024}-${size - 1}/${size}`,
        "content-length": String(size),
      });
      res.flushHeaders();
    });
    await expect(
      transfer({ url: s.base, method: "GET" }, { ...FAST, maxBytes: size }),
    ).rejects.toThrow(/more data than this file can hold/);
    expect(n).toBe(2);
  });

  it("the limit is the largest file Baoboo allows, unless the caller knows the file's size", async () => {
    const { LIMITS } = await import("@baoboo/protocol");
    const t = await import("../src/mcp/transfer.js");
    expect(t.DEFAULT_MAX_BYTES).toBe(LIMITS.file_max_bytes);
  });

  async function cutThenAnswer(
    first: Record<string, string>,
    second: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void,
    data: Buffer,
  ) {
    let n = 0;
    return server((req, res) => {
      n++;
      if (n === 1) {
        res.writeHead(200, { "content-length": String(data.length), ...first });
        return void res.write(data.subarray(0, 40 * 1024));
      }
      second(req, res, n);
    });
  }
  const v1 = Buffer.alloc(120 * 1024, 1);
  const v2 = Buffer.alloc(120 * 1024, 2);
  const whole = (res: http.ServerResponse, b: Buffer, etag = '"v2"') =>
    res.writeHead(200, { "content-length": String(b.length), etag }).end(b);

  it("without an ETag nothing is resumed: the next try takes the whole file, two versions are never joined", async () => {
    const ranges: Array<string | undefined> = [];
    const s = await cutThenAnswer(
      {},
      (req, res) => {
        ranges.push(req.headers.range);
        if (req.headers.range) {
          res.writeHead(206, {
            "content-range": `bytes ${40 * 1024}-${v2.length - 1}/${v2.length}`,
          });
          return void res.end(v2.subarray(40 * 1024));
        }
        whole(res, v2);
      },
      v1,
    );
    const r = await transfer({ url: s.base, method: "GET" }, FAST);
    expect(ranges).toEqual([undefined]);
    expect(Buffer.from(r.body).equals(v2)).toBe(true);
  });

  it("a weak ETag cannot prove the same bytes: nothing is resumed", async () => {
    const ranges: Array<string | undefined> = [];
    const s = await cutThenAnswer(
      { etag: 'W/"v1"' },
      (req, res) => {
        ranges.push(req.headers.range);
        whole(res, v1, 'W/"v1"');
      },
      v1,
    );
    await transfer({ url: s.base, method: "GET" }, FAST);
    expect(ranges).toEqual([undefined]);
  });

  for (const [name, headers] of [
    ["a smaller total", { "content-range": `bytes ${40 * 1024}-${59 * 1024}/${60 * 1024}` }],
    ["an unknown total", { "content-range": `bytes ${40 * 1024}-${v1.length - 1}/*` }],
    [
      "a different total",
      { "content-range": `bytes ${40 * 1024}-${v1.length - 1}/${v1.length + 1}` },
    ],
    [
      "another version's ETag",
      { "content-range": `bytes ${40 * 1024}-${v1.length - 1}/${v1.length}`, etag: '"v2"' },
    ],
  ] as const)
    it(`a resumed answer with ${name} is not joined: the whole file is fetched again`, async () => {
      let asked = 0;
      const s = await cutThenAnswer(
        { etag: '"v1"' },
        (req, res) => {
          if (req.headers.range && asked++ === 0) {
            res.writeHead(206, headers);
            return void res.end(
              v2.subarray(
                40 * 1024,
                "etag" in headers || name === "a different total" ? undefined : 60 * 1024,
              ),
            );
          }
          whole(res, v1, '"v1"');
        },
        v1,
      );
      const r = await transfer({ url: s.base, method: "GET" }, FAST);
      expect(Buffer.from(r.body).equals(v1)).toBe(true);
    });

  it("a resumed answer that ends short is not success", async () => {
    let n = 0;
    const s = await server((req, res) => {
      n++;
      if (!req.headers.range && n === 1) {
        res.writeHead(200, { "content-length": String(v1.length), etag: '"v1"' });
        return void res.write(v1.subarray(0, 40 * 1024));
      }
      if (req.headers.range) {
        res.writeHead(206, {
          "content-range": `bytes ${40 * 1024}-${60 * 1024 - 1}/${v1.length}`,
          etag: '"v1"',
        });
        return void res.end(v1.subarray(40 * 1024, 60 * 1024));
      }
      whole(res, v1, '"v1"');
    });
    const r = await transfer({ url: s.base, method: "GET" }, FAST);
    expect(r.body.length).toBe(v1.length);
  });

  it("a part nobody asked for is not taken as the file", async () => {
    let n = 0;
    const s = await server((_req, res) => {
      if (++n === 1) {
        res.writeHead(206, { "content-range": `bytes 0-9/${v1.length}` });
        return void res.end(v1.subarray(0, 10));
      }
      whole(res, v1, '"v1"');
    });
    const r = await transfer({ url: s.base, method: "GET" }, FAST);
    expect(r.body.length).toBe(v1.length);
    expect(n).toBe(2);
  });

  it("a whole file sent as a part nobody asked for, after a try that received nothing, is not taken", async () => {
    let n = 0;
    const s = await server((_req, res) => {
      n++;
      if (n === 1) {
        res.writeHead(200, { "content-length": String(v1.length), etag: '"v1"' });
        return void res.flushHeaders();
      }
      if (n === 2) {
        res.writeHead(206, { "content-range": `bytes 0-${v2.length - 1}/${v2.length}` });
        return void res.end(v2);
      }
      whole(res, v1, '"v1"');
    });
    const r = await transfer({ url: s.base, method: "GET" }, FAST);
    expect(Buffer.from(r.body).equals(v1)).toBe(true);
    expect(n).toBe(3);
  });

  it("a 303 is followed for a download and never for an upload", async () => {
    const paths: string[] = [];
    const s = await server((req, res) => {
      paths.push(`${req.method} ${req.url}`);
      req.resume();
      if (req.url === "/see") return void res.writeHead(303, { location: "/other" }).end();
      res.writeHead(200).end("ok");
    });
    const g = await transfer({ url: `${s.base}/see`, method: "GET" }, FAST);
    expect(g.status).toBe(200);
    paths.length = 0;
    const p = await transfer(
      { url: `${s.base}/see`, method: "PUT", body: new Uint8Array(4) },
      FAST,
    );
    expect(p.status).toBe(303);
    expect(paths).toEqual(["PUT /see"]);
  });
});
