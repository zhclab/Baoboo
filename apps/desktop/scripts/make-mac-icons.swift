// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3 else { FileHandle.standardError.write(Data("usage: make-mac-icons <brand.png> <out-dir>\n".utf8)); exit(2) }
guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: args[1]) as CFURL, nil),
      let art = CGImageSourceCreateImageAtIndex(src, 0, nil), art.width == 1024, art.height == 1024
else { FileHandle.standardError.write(Data("brand picture must be a 1024x1024 png\n".utf8)); exit(2) }
let out = URL(fileURLWithPath: args[2], isDirectory: true)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

let box: CGFloat = 824, margin: CGFloat = 100, radius: CGFloat = 185, smoothing: CGFloat = 0.6

func squirclePoints(w: CGFloat, r: CGFloat, s: CGFloat) -> [CGPoint] {
  func rad(_ d: CGFloat) -> CGFloat { d * .pi / 180 }
  let p = min((1 + s) * r, w / 2)
  let arcMeasure = 90 * (1 - s)
  let arcLen = sin(rad(arcMeasure / 2)) * r * 2.0.squareRoot()
  let alpha = (90 - arcMeasure) / 2
  let p3p4 = r * tan(rad(alpha / 2))
  let beta = 45 * s
  let c = p3p4 * cos(rad(beta)), d = c * tan(rad(beta))
  let b = (p - arcLen - c - d) / 3, a = 2 * b
  func bez(_ p0: CGPoint, _ p1: CGPoint, _ p2: CGPoint, _ p3: CGPoint, _ n: Int) -> [CGPoint] {
    (1...n).map { i in
      let t = CGFloat(i) / CGFloat(n), u = 1 - t
      return CGPoint(x: u*u*u*p0.x + 3*u*u*t*p1.x + 3*u*t*t*p2.x + t*t*t*p3.x,
                     y: u*u*u*p0.y + 3*u*u*t*p1.y + 3*u*t*t*p2.y + t*t*t*p3.y)
    }
  }
  let s0 = CGPoint(x: w - p, y: 0)
  let c1 = CGPoint(x: s0.x + a + b + c, y: d)
  let curve = bez(s0, CGPoint(x: s0.x + a, y: 0), CGPoint(x: s0.x + a + b, y: 0), c1, 48)
  var q: [CGPoint] = [s0] + curve
  let a1 = CGPoint(x: w - r + r * sin(rad(alpha)), y: r - r * cos(rad(alpha)))
  if abs(a1.x - c1.x) > 0.5 || abs(a1.y - c1.y) > 0.5 { FileHandle.standardError.write(Data("corner geometry mismatch \(a1) \(c1)\n".utf8)); exit(1) }
  for i in 1...96 {
    let th = rad(alpha) + (rad(90 - alpha) - rad(alpha)) * CGFloat(i) / 96
    q.append(CGPoint(x: w - r + r * sin(th), y: r - r * cos(th)))
  }
  for pt in ([s0] + curve).reversed().dropFirst() { q.append(CGPoint(x: w - pt.y, y: w - pt.x)) }
  q.append(CGPoint(x: w, y: p))
  return q
}

func outline(size: CGFloat) -> CGPath {
  let k = size / 1024
  let tr = squirclePoints(w: box, r: radius, s: smoothing)
  var pts: [CGPoint] = []
  for rot in 0..<4 {
    for pt in tr {
      var x = pt.x - box / 2, y = pt.y - box / 2
      for _ in 0..<rot { (x, y) = (-y, x) }
      pts.append(CGPoint(x: (x + box / 2 + margin) * k, y: (y + box / 2 + margin) * k))
    }
  }
  let path = CGMutablePath()
  path.move(to: pts[0])
  for pt in pts.dropFirst() { path.addLine(to: pt) }
  path.closeSubpath()
  return path
}

func render(size: Int) -> CGImage {
  let cs = CGColorSpace(name: CGColorSpace.sRGB)!
  let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.interpolationQuality = .high
  ctx.setShouldAntialias(true)
  let s = CGFloat(size)
  ctx.translateBy(x: 0, y: s); ctx.scaleBy(x: 1, y: -1)
  ctx.addPath(outline(size: s)); ctx.clip()
  let r = CGRect(x: margin * s / 1024, y: margin * s / 1024, width: box * s / 1024, height: box * s / 1024)
  ctx.saveGState(); ctx.translateBy(x: 0, y: r.minY * 2 + r.height); ctx.scaleBy(x: 1, y: -1)
  ctx.draw(art, in: r); ctx.restoreGState()
  return ctx.makeImage()!
}

func write(_ name: String, _ size: Int) {
  let url = out.appendingPathComponent(name) as CFURL
  let dest = CGImageDestinationCreateWithURL(url, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, render(size: size), nil)
  guard CGImageDestinationFinalize(dest) else { FileHandle.standardError.write(Data("cannot write \(name)\n".utf8)); exit(1) }
}

for (n, px) in [("icon_16x16", 16), ("icon_16x16@2x", 32), ("icon_32x32", 32), ("icon_32x32@2x", 64),
                ("icon_128x128", 128), ("icon_128x128@2x", 256), ("icon_256x256", 256), ("icon_256x256@2x", 512),
                ("icon_512x512", 512), ("icon_512x512@2x", 1024)] { write(n + ".png", px) }
write("tauri-128.png", 128); write("tauri-256.png", 256); write("tauri-512.png", 512)
