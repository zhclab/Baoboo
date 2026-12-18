// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { onlyOn } from "../../daemon/test/platform-skip.js";

const desktop = join(__dirname, "..");
const icons = join(desktop, "src-tauri/icons");

type Img = { w: number; h: number; px: Uint8Array };
function decodePng(buf: Buffer): Img {
  let o = 8,
    w = 0,
    h = 0,
    ct = 0;
  const idat: Buffer[] = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o),
      type = buf.toString("latin1", o + 4, o + 8),
      d = buf.subarray(o + 8, o + 8 + len);
    if (type === "IHDR") {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      ct = d[9]!;
      expect(d[8]).toBe(8);
    }
    if (type === "IDAT") idat.push(d);
    o += 12 + len;
  }
  const ch = ct === 6 ? 4 : ct === 2 ? 3 : 0;
  if (!ch) throw new Error(`png colour type ${ct}`);
  const raw = inflateSync(Buffer.concat(idat)),
    stride = w * ch,
    px = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)],
      line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? line[i - ch]! : 0,
        b = prev[i]!,
        c = i >= ch ? prev[i - ch]! : 0;
      const p = a + b - c,
        pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c);
      line[i] =
        (line[i]! +
          (f === 1
            ? a
            : f === 2
              ? b
              : f === 3
                ? (a + b) >> 1
                : f === 4
                  ? pa <= pb && pa <= pc
                    ? a
                    : pb <= pc
                      ? b
                      : c
                  : 0)) &
        255;
    }
    for (let x = 0; x < w; x++)
      for (let k = 0; k < 4; k++) px[(y * w + x) * 4 + k] = k < ch ? line[x * ch + k]! : 255;
    prev = line;
  }
  return { w, h, px };
}
const at = (im: Img, x: number, y: number) =>
  Array.from(im.px.subarray((y * im.w + x) * 4, (y * im.w + x) * 4 + 4));

function icnsMembers(file: string): Map<string, Buffer> {
  const buf = readFileSync(file),
    out = new Map<string, Buffer>();
  expect(buf.toString("latin1", 0, 4)).toBe("icns");
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o + 4);
    out.set(buf.toString("latin1", o, o + 4), buf.subarray(o + 8, o + len));
    o += len;
  }
  return out;
}
const png = (f: string) => decodePng(readFileSync(join(icons, f)));
const biggest = () => decodePng(icnsMembers(join(icons, "icon.icns")).get("ic10")!);

describe("Mac app icon is a rounded square on a transparent canvas", () => {
  for (const [name, get] of [
    ["icon.icns 1024", biggest],
    ["icon.png", () => png("icon.png")],
    ["128x128.png", () => png("128x128.png")],
    ["128x128@2x.png", () => png("128x128@2x.png")],
  ] as const) {
    it(`${name}: corners transparent, centre and edge middles opaque`, () => {
      const im = get(),
        n = im.w - 1,
        m = Math.round(im.w / 2),
        e = Math.round(im.w * 0.1);
      for (const [x, y] of [
        [0, 0],
        [n, 0],
        [0, n],
        [n, n],
        [Math.round(im.w * 0.12), Math.round(im.w * 0.12)],
      ] as [number, number][])
        expect(at(im, x, y)[3], `${name} (${x},${y})`).toBe(0);
      expect(at(im, m, m)[3]).toBe(255);
      for (const [x, y] of [
        [m, e + 2],
        [m, n - e - 2],
        [e + 2, m],
        [n - e - 2, m],
      ] as [number, number][])
        expect(at(im, x, y)[3]).toBe(255);
      expect(at(im, m, Math.round(im.w * 0.05))[3]).toBe(0);
    });
  }

  it("the largest icns member keeps the brand picture unchanged inside the square (uniform scale only)", () => {
    const art = decodePng(readFileSync(join(desktop, "brand/baoboo-1024.png"))),
      im = biggest();
    expect(im.w).toBe(1024);
    for (const [x, y] of [
      [300, 300],
      [512, 150],
      [450, 500],
      [512, 720],
      [700, 880],
      [200, 512],
    ] as [number, number][]) {
      const ax = Math.round(((x - 100) * 1024) / 824),
        ay = Math.round(((y - 100) * 1024) / 824);
      const a = at(art, ax, ay),
        b = at(im, x, y);
      for (let k = 0; k < 3; k++)
        expect(Math.abs(a[k]! - b[k]!), `(${x},${y}) channel ${k}`).toBeLessThanOrEqual(24);
    }
    expect(at(im, 105, 512)[3]).toBe(255);
    expect(at(im, 95, 512)[3]).toBe(0);
  });

  it.skipIf(onlyOn(["darwin"], "the macOS icon generator"))(
    "the committed files are what the generator makes",
    { timeout: 60_000 },
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "baoboo-icon-check-"));
      try {
        execFileSync("node", [join(desktop, "scripts/make-mac-icons.mjs"), "--out", tmp], {
          stdio: "pipe",
        });
        const same = (a: Img, b: Img) => {
          expect([a.w, a.h]).toEqual([b.w, b.h]);
          let worst = 0;
          for (let i = 0; i < a.px.length; i++)
            worst = Math.max(worst, Math.abs(a.px[i]! - b.px[i]!));
          expect(worst).toBeLessThanOrEqual(1);
        };
        for (const f of ["icon.png", "128x128.png", "128x128@2x.png"])
          same(decodePng(readFileSync(join(tmp, f))), png(f));
        const want = icnsMembers(join(tmp, "icon.icns")),
          have = icnsMembers(join(icons, "icon.icns"));
        expect([...have.keys()].sort()).toEqual([...want.keys()].sort());
        for (const [k, v] of want)
          if (v.subarray(1, 4).toString() === "PNG") same(decodePng(v), decodePng(have.get(k)!));
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );
});
