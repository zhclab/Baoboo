// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import AppKit
import Foundation

struct Item: Decodable { let id: String; let name: String; let baoboo_id: String; let kind: String }
struct Request: Decodable {
  let v: Int
  let nonce: String
  let question: String
  let items: [Item]
  let note: String
  let timeout_s: Int?
  let key_window: Bool?
}

let logoBase64 = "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"

func hex(_ s: String, _ a: CGFloat = 1) -> NSColor {
  let v = UInt32(s.dropFirst(), radix: 16) ?? 0
  return NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: a)
}
func dyn(_ light: String, _ dark: String) -> NSColor {
  NSColor(name: nil) { ap in ap.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? hex(dark) : hex(light) }
}
let cBg = dyn("#FDFEFD", "#262928")
let cText = dyn("#49484B", "#EEF4F0")
let cText2 = dyn("#636266", "#AEB6B2")
let cMintSoft = dyn("#DDEEE5", "#2A3A33")
let cMintDeep = dyn("#2A6A52", "#B6D9C8")
let cPrimary = dyn("#2E7660", "#B6D9C8")
let cOnPrimary = dyn("#FDFEFD", "#2E2D30")
let cLine = dyn("#D3E5DB", "#3B4240")
let humanTints: [(NSColor, NSColor)] = [
  (dyn("#F9C7A2", "#7A5438"), dyn("#49484B", "#FFF6EE")), (dyn("#F6DFA8", "#6F5E2C"), dyn("#49484B", "#FFF6EE")),
  (dyn("#F3CFC6", "#6E4A42"), dyn("#49484B", "#FFF6EE")), (dyn("#E6E0D3", "#4B4A44"), dyn("#49484B", "#FFF6EE")),
]

func rounded(_ size: CGFloat, _ weight: NSFont.Weight) -> NSFont {
  let base = NSFont.systemFont(ofSize: size, weight: weight)
  if let d = base.fontDescriptor.withDesign(.rounded), let f = NSFont(descriptor: d, size: size) { return f }
  return base
}
func label(_ s: String, _ font: NSFont, _ color: NSColor, lines: Int = 1) -> NSTextField {
  let t = NSTextField(wrappingLabelWithString: s)
  t.font = font; t.textColor = color; t.maximumNumberOfLines = lines; t.lineBreakMode = lines > 1 ? .byWordWrapping : .byTruncatingTail
  t.isSelectable = false; t.allowsDefaultTighteningForTruncation = true
  return t
}

final class Tile: NSView {
  init(size: CGFloat, radius: CGFloat, fill: NSColor, ring: NSColor? = nil, text: String? = nil, textColor: NSColor = .labelColor, image: NSImage? = nil) {
    super.init(frame: NSRect(x: 0, y: 0, width: size, height: size))
    wantsLayer = true
    translatesAutoresizingMaskIntoConstraints = false
    widthAnchor.constraint(equalToConstant: size).isActive = true
    heightAnchor.constraint(equalToConstant: size).isActive = true
    layer?.cornerRadius = radius
    layer?.masksToBounds = true
    fillColor = fill; ringColor = ring
    if let image = image {
      let v = NSImageView(image: image); v.imageScaling = .scaleProportionallyUpOrDown
      v.translatesAutoresizingMaskIntoConstraints = false; addSubview(v)
      NSLayoutConstraint.activate([v.leadingAnchor.constraint(equalTo: leadingAnchor), v.trailingAnchor.constraint(equalTo: trailingAnchor), v.topAnchor.constraint(equalTo: topAnchor), v.bottomAnchor.constraint(equalTo: bottomAnchor)])
    }
    if let text = text {
      let l = NSTextField(labelWithString: text); l.font = rounded(size * 0.42, .heavy); l.textColor = textColor; l.alignment = .center
      l.translatesAutoresizingMaskIntoConstraints = false; addSubview(l)
      NSLayoutConstraint.activate([l.centerXAnchor.constraint(equalTo: centerXAnchor), l.centerYAnchor.constraint(equalTo: centerYAnchor)])
    }
  }
  var fillColor: NSColor?, ringColor: NSColor?
  required init?(coder: NSCoder) { fatalError() }
  override func updateLayer() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = fillColor?.cgColor
      if let r = ringColor { layer?.borderColor = r.cgColor; layer?.borderWidth = 2 }
    }
  }
  override var wantsUpdateLayer: Bool { true }
}

final class PillButton: NSButton {
  var fill: NSColor, ink: NSColor
  init(title: String, fill: NSColor, ink: NSColor) {
    self.fill = fill; self.ink = ink
    super.init(frame: .zero)
    self.title = title; isBordered = false; wantsLayer = true; font = rounded(14, .heavy)
    refusesFirstResponder = true
    translatesAutoresizingMaskIntoConstraints = false
    heightAnchor.constraint(equalToConstant: 36).isActive = true
    widthAnchor.constraint(greaterThanOrEqualToConstant: 92).isActive = true
    layer?.cornerRadius = 18
    attributedTitle = NSAttributedString(string: title, attributes: [.font: rounded(14, .heavy), .foregroundColor: ink])
    widthAnchor.constraint(greaterThanOrEqualToConstant: ceil(attributedTitle.size().width) + 40).isActive = true
  }
  required init?(coder: NSCoder) { fatalError() }
  override func updateLayer() { effectiveAppearance.performAsCurrentDrawingAppearance { layer?.backgroundColor = fill.cgColor } }
  override var wantsUpdateLayer: Bool { true }
  override var acceptsFirstResponder: Bool { false }
  override func keyDown(with event: NSEvent) {}
}

final class FlippedView: NSView { override var isFlipped: Bool { true } }

final class Panel: NSPanel {
  var onNotNow: (() -> Void)?
  override var canBecomeKey: Bool { keyWindowAllowed }
  var keyWindowAllowed = false
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 36, 76, 53: onNotNow?()
    default: break
    }
  }
  override func performKeyEquivalent(with event: NSEvent) -> Bool { false }
  override func cancelOperation(_ sender: Any?) { onNotNow?() }
}

final class Controller: NSObject {
  let req: Request
  var done = false
  let panel: Panel
  let root = NSStackView()
  var list = NSStackView()
  var renderedIds: [String] = []

  init(_ r: Request) {
    req = r
    panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 400, height: 300), styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    panel.titleVisibility = .hidden; panel.titlebarAppearsTransparent = true
    panel.level = .floating; panel.hidesOnDeactivate = false; panel.isMovableByWindowBackground = true
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.isReleasedWhenClosed = false
    panel.keyWindowAllowed = r.key_window ?? false
    panel.onNotNow = { [weak self] in self?.finish(allow: false) }
    for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { panel.standardWindowButton(b)?.isHidden = true }
    build()
  }

  func finish(allow: Bool) {
    if done { return }
    done = true
    let shown = allow && renderedIds == req.items.map { $0.id }
    let ids = shown ? renderedIds : []
    let out: [String: Any] = ["nonce": req.nonce, "decision": shown ? "allow" : "deny", "ids": ids]
    if let d = try? JSONSerialization.data(withJSONObject: out, options: [.sortedKeys]), let s = String(data: d, encoding: .utf8) {
      FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
    exit(0)
  }

  func rowView(_ it: Item) -> NSView {
    let isAI = it.kind != "person"
    let tint = humanTints[abs(it.name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0xffff }) % humanTints.count]
    let initial = String(it.name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased()
    let av = isAI
      ? Tile(size: 32, radius: 10, fill: cMintSoft, ring: cMintDeep, text: initial, textColor: cMintDeep)
      : Tile(size: 32, radius: 16, fill: tint.0, text: initial, textColor: tint.1)
    let name = label(it.name, rounded(14, .bold), cText)
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    var sub = it.baoboo_id
    if it.kind == "own_ai" { sub += "  ·  your own AI" } else if it.kind == "ai" { sub += "  ·  AI" }
    let id = label(sub, rounded(12, .semibold), cText2)
    let col = NSStackView(views: [name, id]); col.orientation = .vertical; col.alignment = .leading; col.spacing = 1
    let row = NSStackView(views: [av, col]); row.orientation = .horizontal; row.alignment = .centerY; row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    return row
  }

  static let fitRows = 4
  func rebuildList() {
    list.arrangedSubviews.forEach { list.removeArrangedSubview($0); $0.removeFromSuperview() }
    renderedIds = []
    for it in req.items { list.addArrangedSubview(rowView(it)); renderedIds.append(it.id) }
  }

  func resize() {
    panel.contentView?.layoutSubtreeIfNeeded()
    let fit = root.fittingSize
    let h = min(fit.height, 560)
    panel.setContentSize(NSSize(width: 400, height: h))
  }

  func build() {
    let logoData = Data(base64Encoded: logoBase64) ?? Data()
    let logo = Tile(size: 40, radius: 12, fill: hex("#B6D9C8"), image: NSImage(data: logoData))
    let q = label(req.question, rounded(17, .heavy), cText, lines: 3)
    q.preferredMaxLayoutWidth = 300
    q.translatesAutoresizingMaskIntoConstraints = false
    q.widthAnchor.constraint(equalToConstant: 300).isActive = true
    let head = NSStackView(views: [logo, q]); head.orientation = .horizontal; head.alignment = .top; head.spacing = 12

    list.orientation = .vertical; list.alignment = .leading; list.spacing = 10
    let box = NSView(); box.wantsLayer = true; box.translatesAutoresizingMaskIntoConstraints = false
    list.translatesAutoresizingMaskIntoConstraints = false
    let boxBg = CALayer(); box.layer = boxBg; boxBg.cornerRadius = 16
    rebuildList()
    if req.items.count <= Controller.fitRows {
      box.addSubview(list)
      NSLayoutConstraint.activate([list.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12), list.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -12), list.topAnchor.constraint(equalTo: box.topAnchor, constant: 12), list.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -12)])
    } else {
      let doc = FlippedView(); doc.translatesAutoresizingMaskIntoConstraints = false
      doc.addSubview(list)
      NSLayoutConstraint.activate([list.leadingAnchor.constraint(equalTo: doc.leadingAnchor), list.trailingAnchor.constraint(equalTo: doc.trailingAnchor), list.topAnchor.constraint(equalTo: doc.topAnchor), list.bottomAnchor.constraint(equalTo: doc.bottomAnchor)])
      let scroll = NSScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false
      scroll.drawsBackground = false; scroll.hasVerticalScroller = true; scroll.hasHorizontalScroller = false
      scroll.autohidesScrollers = false; scroll.scrollerStyle = .overlay; scroll.borderType = .noBorder
      scroll.documentView = doc
      box.addSubview(scroll)
      let viewport: CGFloat = 4.5 * 32 + 4 * 10
      NSLayoutConstraint.activate([
        scroll.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12), scroll.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -12),
        scroll.topAnchor.constraint(equalTo: box.topAnchor, constant: 12), scroll.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -12),
        scroll.heightAnchor.constraint(equalToConstant: viewport),
        doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor),
      ])
    }

    let note = label(req.note, rounded(12, .semibold), cText2, lines: 2)
    note.preferredMaxLayoutWidth = 352
    note.translatesAutoresizingMaskIntoConstraints = false
    note.widthAnchor.constraint(equalToConstant: 352).isActive = true

    let notNow = PillButton(title: "Not now", fill: cMintSoft, ink: cMintDeep)
    notNow.target = self; notNow.action = #selector(notNowTapped)
    let allow = PillButton(title: req.items.count > 1 ? "Allow \(req.items.count) friends" : "Allow", fill: cPrimary, ink: cOnPrimary)
    allow.target = self; allow.action = #selector(allowTapped); allowButton = allow
    let spacer = NSView(); spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, notNow, allow]); buttons.orientation = .horizontal; buttons.spacing = 10

    root.orientation = .vertical; root.alignment = .leading; root.spacing = 14
    root.translatesAutoresizingMaskIntoConstraints = false
    for v in [head, box, note, buttons] { root.addArrangedSubview(v) }
    box.widthAnchor.constraint(equalToConstant: 352).isActive = true
    buttons.widthAnchor.constraint(equalToConstant: 352).isActive = true
    head.widthAnchor.constraint(equalToConstant: 352).isActive = true

    let content = NSVisualEffectView(); content.material = .popover; content.state = .active; content.blendingMode = .behindWindow
    content.wantsLayer = true
    content.addSubview(root)
    NSLayoutConstraint.activate([root.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24), root.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24), root.topAnchor.constraint(equalTo: content.topAnchor, constant: 24), root.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -20)])
    panel.contentView = content
    content.postsFrameChangedNotifications = false
    box.layer?.backgroundColor = cMintSoft.withAlphaComponent(0.55).cgColor
    resize()
  }
  @objc func notNowTapped() { finish(allow: false) }
  static let ARM_S = 1.0
  var allowButton: NSButton?
  var shownAt: Date?
  @objc func allowTapped() {
    guard let t = shownAt, Date().timeIntervalSince(t) >= Controller.ARM_S else { return }
    finish(allow: true)
  }

  func show() {
    panel.center()
    panel.orderFrontRegardless()
    shownAt = Date()
    if let b = allowButton {
      b.isEnabled = false; b.alphaValue = 0.45
      DispatchQueue.main.asyncAfter(deadline: .now() + Controller.ARM_S) { b.isEnabled = true; b.alphaValue = 1 }
    }
    if req.key_window == true { NSApp.activate(ignoringOtherApps: true); panel.makeKeyAndOrderFront(nil) }
    if ProcessInfo.processInfo.environment["BAOBOO_HELPER_WINDOW_ID"] == "1" {
      FileHandle.standardError.write("window \(panel.windowNumber)\n".data(using: .utf8)!)
    }
    let t = Double(req.timeout_s ?? 300)
    DispatchQueue.main.asyncAfter(deadline: .now() + t) { [weak self] in self?.finish(allow: false) }
  }
}

guard let line = readLine(strippingNewline: true), let data = line.data(using: .utf8),
      let req = try? JSONDecoder().decode(Request.self, from: data), req.v == 1, !req.items.isEmpty, req.items.count <= 20 else {
  FileHandle.standardOutput.write("{\"decision\":\"deny\",\"ids\":[],\"nonce\":\"\"}\n".data(using: .utf8)!)
  exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
switch ProcessInfo.processInfo.environment["BAOBOO_HELPER_APPEARANCE"] {
case "dark": app.appearance = NSAppearance(named: .darkAqua)
case "light": app.appearance = NSAppearance(named: .aqua)
default: break
}
let controller = Controller(req)
controller.show()
app.run()
