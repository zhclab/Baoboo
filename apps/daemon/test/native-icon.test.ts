// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");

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
describe("the native icon keeps the whole puppy inside the tile", () => {
  const im = decodePng(readFileSync(join(root, "native/baoboo-icon.png")));
  const bg = [0xb6, 0xd9, 0xc8];
  const isDrawing = (x: number, y: number) => {
    const o = (y * im.w + x) * 4;
    return [0, 1, 2].some((k) => Math.abs(im.px[o + k]! - bg[k]!) > 6);
  };
  it("is square, 128 px, with the brand mint in every corner", () => {
    expect([im.w, im.h]).toEqual([128, 128]);
    for (const [x, y] of [
      [0, 0],
      [127, 0],
      [0, 127],
      [127, 127],
    ] as const)
      expect(isDrawing(x!, y!)).toBe(false);
  });
  it("leaves at least 8 px of plain mint on all four sides of the drawing (it was cut off at the edge before)", () => {
    let l = im.w,
      r = -1,
      t = im.h,
      b = -1;
    for (let y = 0; y < im.h; y++)
      for (let x = 0; x < im.w; x++)
        if (isDrawing(x, y)) {
          l = Math.min(l, x);
          r = Math.max(r, x);
          t = Math.min(t, y);
          b = Math.max(b, y);
        }
    expect(r).toBeGreaterThan(l);
    expect(l).toBeGreaterThanOrEqual(8);
    expect(t).toBeGreaterThanOrEqual(8);
    expect(im.w - 1 - r).toBeGreaterThanOrEqual(8);
    expect(im.h - 1 - b).toBeGreaterThanOrEqual(8);
  });
});
