// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import AppKit
import CryptoKit
import Foundation
import Security

indirect enum J {
  case str(String), int(Int64), bool(Bool), arr([J]), obj([String: J]), null
}
struct Bad: Error { let why: String }

struct Reader {
  let u: [UInt8]
  var i = 0
  var depth = 0
  init(_ s: String) { u = Array(s.utf8) }
  mutating func ws() { while i < u.count, u[i] == 0x20 || u[i] == 0x09 || u[i] == 0x0a || u[i] == 0x0d { i += 1 } }
  mutating func lit(_ w: String, _ v: J) throws -> J {
    let b = Array(w.utf8)
    guard i + b.count <= u.count, Array(u[i..<i + b.count]) == b else { throw Bad(why: "json") }
    i += b.count
    return v
  }
  mutating func hex4() throws -> UInt32 {
    guard i + 4 <= u.count, let s = String(bytes: u[i..<i + 4], encoding: .ascii), s.allSatisfy({ $0.isHexDigit }), let v = UInt32(s, radix: 16) else { throw Bad(why: "json") }
    i += 4
    return v
  }
  mutating func string() throws -> String {
    i += 1
    var out: [UInt8] = []
    while true {
      guard i < u.count else { throw Bad(why: "json") }
      let c = u[i]
      if c == 0x22 { i += 1; break }
      if c < 0x20 { throw Bad(why: "json") }
      if c != 0x5c { out.append(c); i += 1; continue }
      i += 1
      guard i < u.count else { throw Bad(why: "json") }
      let e = u[i]; i += 1
      switch e {
      case 0x22: out.append(0x22)
      case 0x5c: out.append(0x5c)
      case 0x2f: out.append(0x2f)
      case 0x62: out.append(0x08)
      case 0x66: out.append(0x0c)
      case 0x6e: out.append(0x0a)
      case 0x72: out.append(0x0d)
      case 0x74: out.append(0x09)
      case 0x75:
        var cp = try hex4()
        if cp >= 0xdc00 && cp <= 0xdfff { throw Bad(why: "surrogate") }
        if cp >= 0xd800 && cp <= 0xdbff {
          guard i + 1 < u.count, u[i] == 0x5c, u[i + 1] == 0x75 else { throw Bad(why: "surrogate") }
          i += 2
          let lo = try hex4()
          guard lo >= 0xdc00 && lo <= 0xdfff else { throw Bad(why: "surrogate") }
          cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00)
        }
        guard let sc = Unicode.Scalar(cp) else { throw Bad(why: "json") }
        out.append(contentsOf: Array(String(Character(sc)).utf8))
      default: throw Bad(why: "json")
      }
    }
    var it = out.makeIterator(), dec = UTF8(), t = String.UnicodeScalarView()
    while true {
      switch dec.decode(&it) {
      case .scalarValue(let v): t.append(v)
      case .emptyInput: return String(t)
      case .error: throw Bad(why: "json")
      }
    }
  }
  mutating func number() throws -> J {
    let s = i
    if u[i] == 0x30 { i += 1 } else { while i < u.count, u[i] >= 0x30 && u[i] <= 0x39 { i += 1 } }
    if i < u.count, u[i] == 0x2e || u[i] == 0x65 || u[i] == 0x45 || (u[i] >= 0x30 && u[i] <= 0x39) { throw Bad(why: "number") }
    guard i - s <= 16, let n = Int64(String(bytes: u[s..<i], encoding: .ascii)!), n <= 9007199254740991 else { throw Bad(why: "number") }
    return .int(n)
  }
  mutating func value() throws -> J {
    ws()
    guard i < u.count else { throw Bad(why: "json") }
    switch u[i] {
    case 0x7b, 0x5b:
      depth += 1
      guard depth <= 64 else { throw Bad(why: "depth") }
      defer { depth -= 1 }
      let isObj = u[i] == 0x7b
      i += 1
      var m: [String: J] = [:], a: [J] = [], seen = Set<[UInt8]>()
      ws()
      if i < u.count, u[i] == (isObj ? 0x7d : 0x5d) { i += 1; return isObj ? .obj(m) : .arr(a) }
      while true {
        if isObj {
          ws()
          guard i < u.count, u[i] == 0x22 else { throw Bad(why: "json") }
          let k = try string()
          guard seen.insert(Array(k.utf8)).inserted, m[k] == nil else { throw Bad(why: "duplicate_key") }
          ws()
          guard i < u.count, u[i] == 0x3a else { throw Bad(why: "json") }
          i += 1
          m[k] = try value()
        } else {
          a.append(try value())
        }
        ws()
        guard i < u.count else { throw Bad(why: "json") }
        if u[i] == 0x2c { i += 1; continue }
        if u[i] == (isObj ? 0x7d : 0x5d) { i += 1; return isObj ? .obj(m) : .arr(a) }
        throw Bad(why: "json")
      }
    case 0x22: return .str(try string())
    case 0x74: return try lit("true", .bool(true))
    case 0x66: return try lit("false", .bool(false))
    case 0x6e: return try lit("null", .null)
    case 0x30...0x39: return try number()
    default: throw Bad(why: "json")
    }
  }
}
func parseJ(_ s: String) throws -> J {
  var r = Reader(s)
  let v = try r.value()
  r.ws()
  guard r.i == r.u.count else { throw Bad(why: "json") }
  return v
}
func hasControlOrLone(_ s: String) -> Bool {
  for u in s.unicodeScalars { if u.value < 0x20 || (u.value >= 0x7f && u.value <= 0x9f) { return true } }
  return false
}
func canon(_ j: J) throws -> String {
  switch j {
  case .str(let s):
    if hasControlOrLone(s) { throw Bad(why: "control") }
    var o = "\""
    for c in s.unicodeScalars {
      if c == "\\" { o += "\\\\" } else if c == "\"" { o += "\\\"" } else { o.unicodeScalars.append(c) }
    }
    return o + "\""
  case .int(let n): return String(n)
  case .bool(let b): return b ? "true" : "false"
  case .null: throw Bad(why: "null")
  case .arr(let a): return "[" + (try a.map(canon)).joined(separator: ",") + "]"
  case .obj(let m):
    let keys = m.keys.sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
    var parts: [String] = []
    for k in keys {
      guard k.unicodeScalars.allSatisfy({ ($0.value >= 0x61 && $0.value <= 0x7a) || ($0.value >= 0x30 && $0.value <= 0x39) || $0.value == 0x5f }) else { throw Bad(why: "key") }
      parts.append("\"\(k)\":" + (try canon(m[k]!)))
    }
    return "{" + parts.joined(separator: ",") + "}"
  }
}
func sameBytes(_ a: String, _ b: String) -> Bool { Array(a.utf8) == Array(b.utf8) }

func obj(_ j: J, req: Set<String>, opt: Set<String> = []) throws -> [String: J] {
  guard case .obj(let m) = j else { throw Bad(why: "object") }
  for k in m.keys where !req.contains(k) && !opt.contains(k) { throw Bad(why: "unknown_field") }
  for k in req where m[k] == nil { throw Bad(why: "missing_field") }
  return m
}
func str(_ j: J?) throws -> String { guard case .str(let s)? = j else { throw Bad(why: "string") }; return s }
func int(_ j: J?) throws -> Int64 { guard case .int(let n)? = j else { throw Bad(why: "int") }; return n }
func bool(_ j: J?) throws -> Bool { guard case .bool(let b)? = j else { throw Bad(why: "bool") }; return b }

struct BS: Hashable, ExpressibleByStringLiteral, CustomStringConvertible {
  let s: String
  let bytes: [UInt8]
  init(_ s: String) { self.s = s; bytes = Array(s.utf8) }
  init(stringLiteral v: String) { self.init(v) }
  static func == (l: BS, r: BS) -> Bool { l.bytes == r.bytes }
  func hash(into h: inout Hasher) { h.combine(bytes) }
  var description: String { s }
}
func bs(_ j: J?) throws -> BS { BS(try str(j)) }

struct Grant {
  let id, grantee, digits, projectDir, level, budget: BS
  let name: String
  let conv, expires: BS?
  let network: Bool
  let rev: Int64
}
struct Source: Equatable { let host, session, projectDir: BS }
struct Aud { let id, kind: BS; let conv: BS?; let name: String?; let excluded: [BS]; let scope: String }
struct Doc {
  let raw: [String: J]
  let ai, device, owner: BS
  let epoch: Int64
  let source: Source?
  let grants: [Grant]
  let audiences: [Aud]
  let approvers: [(keyId: String, alg: String, pub: String)]
  let startOver: Bool
  var devices: [(keyId: String, pub: String, name: String)] = []
}
let DOC_REQ: Set<String> = ["v", "ai_id", "device_id", "owner_id", "epoch", "share_epoch", "folded_rev_seq", "issued_at", "grants"]
let GRANT_REQ: Set<String> = ["grant_id", "rev", "grantee", "grantee_baoboo_id", "grantee_name", "project_dir", "level", "tool_network", "budget", "issued_at", "issued_epoch"]

func parseDoc(_ text: String, withApprovers: Bool) throws -> Doc {
  let j = try parseJ(text)
  guard sameBytes(try canon(j), text) else { throw Bad(why: "not_canonical") }
  let m = try obj(j, req: withApprovers ? DOC_REQ.union(["approvers"]) : DOC_REQ, opt: ["source", "start_over", "audiences", "owner_rows"])
  let docVersion = try int(m["v"])
  guard docVersion == 1 || docVersion == 2 else { throw Bad(why: "version") }
  let ver = docVersion
  var devs: [(keyId: String, pub: String, name: String)] = []
  if let rows = m["owner_rows"] {
    guard case .arr(let ra) = rows, !ra.isEmpty, ver == 2 else { throw Bad(why: "owner_rows") }
    for r in ra {
      let o = try obj(r, req: ["kind", "rev", "issued_at", "issued_epoch", "devices"])
      guard sameBytes(try str(o["kind"]), "owner_devices") else { throw Bad(why: "owner_rows") }
      _ = try int(o["rev"]); _ = try str(o["issued_at"]); _ = try int(o["issued_epoch"])
      guard case .arr(let da)? = o["devices"], !da.isEmpty, da.count <= 8 else { throw Bad(why: "owner_rows") }
      for d in da {
        let k = try obj(d, req: ["key_id", "alg", "public_key", "name", "added_epoch"])
        guard sameBytes(try str(k["alg"]), "ed25519") else { throw Bad(why: "owner_rows") }
        _ = try int(k["added_epoch"])
        devs.append((keyId: try str(k["key_id"]), pub: try str(k["public_key"]), name: try str(k["name"])))
      }
    }
  }
  if let so = m["start_over"] { guard case .bool(true) = so else { throw Bad(why: "start_over") } }
  var src: Source? = nil
  if let s = m["source"] {
    let o = try obj(s, req: ["host", "native_session_id", "project_dir"])
    src = Source(host: try bs(o["host"]), session: try bs(o["native_session_id"]), projectDir: try bs(o["project_dir"]))
  }
  guard case .arr(let ga)? = m["grants"] else { throw Bad(why: "grants") }
  var gs: [Grant] = []
  for g in ga {
    let o = try obj(g, req: GRANT_REQ, opt: ["conversation_id", "expires_at"])
    let level = try bs(o["level"]), budget = try bs(o["budget"])
    guard (["ask", "sandbox", "codrive"] as [BS]).contains(level), (["light", "standard", "heavy"] as [BS]).contains(budget) else { throw Bad(why: "enum") }
    gs.append(Grant(id: try bs(o["grant_id"]), grantee: try bs(o["grantee"]), digits: try bs(o["grantee_baoboo_id"]),
                    projectDir: try bs(o["project_dir"]), level: level, budget: budget, name: try str(o["grantee_name"]),
                    conv: o["conversation_id"] == nil ? nil : try bs(o["conversation_id"]),
                    expires: o["expires_at"] == nil ? nil : try bs(o["expires_at"]),
                    network: try bool(o["tool_network"]), rev: try int(o["rev"])))
    _ = try str(o["issued_at"]); _ = try int(o["issued_epoch"])
  }
  var auds: [Aud] = []
  if let ra = m["audiences"] {
    guard docVersion == 2, case .arr(let rows) = ra, !rows.isEmpty, let s = src else { throw Bad(why: "audiences") }
    for r in rows {
      let o = try obj(r, req: ["audience_id", "rev", "kind", "level", "host", "native_session_id", "project_dir", "excluded", "issued_at", "issued_epoch"], opt: ["conversation_id", "shown_name"])
      let kind = try bs(o["kind"])
      guard try bs(o["level"]) == "ask", try bs(o["host"]) == s.host, try bs(o["native_session_id"]) == s.session, try bs(o["project_dir"]) == s.projectDir else { throw Bad(why: "audience_scope") }
      guard (kind == "group" && o["conversation_id"] != nil && o["shown_name"] != nil) || (kind == "friends" && o["conversation_id"] == nil && o["shown_name"] == nil) else { throw Bad(why: "audience_kind") }
      guard case .arr(let ex)? = o["excluded"] else { throw Bad(why: "audience_excluded") }
      var out: [BS] = []
      for e in ex { let p = try obj(e, req: ["actor_id", "baoboo_id"]); out.append(try bs(p["actor_id"])); _ = try str(p["baoboo_id"]) }
      _ = try int(o["rev"]); _ = try str(o["issued_at"]); _ = try int(o["issued_epoch"])
      let scope = try canon(.obj(o.filter { !["excluded", "rev", "issued_at", "issued_epoch"].contains($0.key) }))
      auds.append(Aud(id: try bs(o["audience_id"]), kind: kind, conv: o["conversation_id"] == nil ? nil : try bs(o["conversation_id"]), name: o["shown_name"] == nil ? nil : try str(o["shown_name"]), excluded: out, scope: scope))
    }
  }
  var aps: [(keyId: String, alg: String, pub: String)] = []
  if withApprovers {
    guard case .arr(let aa)? = m["approvers"] else { throw Bad(why: "approvers") }
    for a in aa {
      let o = try obj(a, req: ["key_id", "alg", "public_key", "kind", "added_epoch"])
      aps.append((keyId: try str(o["key_id"]), alg: try str(o["alg"]), pub: try str(o["public_key"])))
      _ = try str(o["kind"]); _ = try int(o["added_epoch"])
    }
  }
  _ = try int(m["share_epoch"]); _ = try int(m["folded_rev_seq"]); _ = try str(m["issued_at"])
  return Doc(raw: m, ai: try bs(m["ai_id"]), device: try bs(m["device_id"]), owner: try bs(m["owner_id"]), epoch: try int(m["epoch"]),
             source: src, grants: gs, audiences: auds, approvers: aps, startOver: m["start_over"] != nil, devices: devs)
}

struct Hints {
  var ai: String?, ownerName: String?, ownerId: String?
  var kinds: [BS: BS] = [:], chats: [BS: String] = [:], lookalike: [BS] = []
}
let WS: Set<UInt32> = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]
func invisible(_ v: UInt32) -> Bool {
  v < 0x20 || (v >= 0x7f && v <= 0x9f) || v == 0xad || v == 0x61c || v == 0x180e || (v >= 0x200b && v <= 0x200f) || (v >= 0x2028 && v <= 0x202e) || (v >= 0x2060 && v <= 0x206f) || v == 0xfeff
}
func cleanHint(_ s: String) -> String {
  var t = String.UnicodeScalarView()
  for u in s.unicodeScalars { t.append(invisible(u.value) ? " " : u) }
  var out = String.UnicodeScalarView(); var space = false
  for u in t { if WS.contains(u.value) { space = true } else { if space && !out.isEmpty { out.append(" ") }; space = false; out.append(u) } }
  let cps = Array(out)
  if cps.count > 64 { var r = String.UnicodeScalarView(); r.append(contentsOf: cps[0..<63]); return String(r) + "…" }
  return String(out)
}
let LEVEL_LABEL: [BS: String] = ["ask": "Ask", "sandbox": "Separate copy", "codrive": "Co-drive"]
let LEVEL_RANK: [BS: Int] = ["ask": 0, "sandbox": 1, "codrive": 2]
let LEVELS_OFFERED: [BS] = ["ask"]
let BUDGET_RANK: [BS: Int] = ["light": 0, "standard": 1, "heavy": 2]
let BUDGET_LABEL: [BS: String] = ["light": "Low", "standard": "Standard", "heavy": "High"]
let NOTE_ASK = "They can ask about everything already in this conversation, including things you said or pasted earlier and files it has read. They can't change files or run commands."
let NOTE_ASK_CODEX = "They can ask about everything already in this conversation, including things you said or pasted earlier and files it has read. They can't change files or use the network. On Codex the AI can still run read-only commands."
let NOTE_SANDBOX = "The AI works for {name} in a separate copy of this project, and commands it runs get no network. This is a preview: it is not yet proven on this computer that the copy can't read your other files. You review the changes before they reach your project. This uses more of your AI plan."
let NOTE_CODRIVE = "Co-drive lets {name} (Baoboo ID {id}) work in your live conversation. {name}, and the Baoboo service that relays their messages, can run commands and change files on this computer through this conversation, with everything the conversation is allowed to do. Baoboo cannot check that a message really came from {name}. There is no undo. Baoboo keeps a record of who asked for what."
let NOTE_CODRIVE_SELF = "Co-drive lets you work in your live conversation from your phone or another computer. You, and the Baoboo service that relays your messages, can run commands and change files on this computer through this conversation, with everything the conversation is allowed to do. Baoboo cannot check that a message really came from you. There is no undo. Baoboo keeps a record of who asked for what."
let NOTE_CODRIVE_SESSION = "While co-drive is on, this conversation asks nobody for confirmation, not even you: it runs commands and changes files without asking first, for everyone, including your own messages in it. Your other conversations are not affected. Baoboo adds a small hook to this project's local Claude Code settings to do that, and removes it when you stop co-drive."
let NOTE_WIDEN = "Only the lines above change."
let NOTE_SOURCE = "The kept approvals apply to the new conversation. Answers can draw on the new conversation's history."
let NOTE_NARROW = "This only takes access away."
let QUESTION_DEVICE = "Let this Baoboo app give your AIs instructions?"
func deviceNote(_ name: String, _ code: String) -> String { "Messages you send from \"\(name)\" will reach your shared conversations as if you typed them. Check that this code matches: \(code)." }
func deviceCode(_ keyIdHex: String) -> String {
  let n = (UInt32(String(keyIdHex.prefix(8)), radix: 16) ?? 0) % 1_000_000
  let d = String(format: "%06u", n)
  return "\(d.prefix(3)) \(d.suffix(3))"
}
let HINT_LOOKALIKE = "Some names look alike: check the Baoboo IDs."
let HINT_MIXED = "A name mixes alphabets: check the Baoboo ID."
let MIXED_MARK = " (mixed alphabets)"
let LOOKALIKE_MARK = " (look-alike letters)"
let HINT_LOOKALIKE_LETTERS = "A name is written in letters that look like other letters: check the Baoboo ID."
let LOOKALIKE: [Character: Character] = ["а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ԛ": "q", "ԝ": "w", "к": "k", "м": "m", "т": "t", "в": "b", "н": "h", "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "У": "Y", "І": "I", "Ј": "J", "Ѕ": "S", "α": "a", "ο": "o", "ν": "v", "ρ": "p", "ι": "i", "κ": "k", "υ": "u", "χ": "x", "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H", "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X"]
let SCRIPT_RANGES: [(Int, UInt32, UInt32)] = [
  (0, 0x41, 0x5a), (0, 0x61, 0x7a), (0, 0xaa, 0xaa), (0, 0xba, 0xba), (0, 0xc0, 0xd6), (0, 0xd8, 0xf6), (0, 0xf8, 0x24f),
  (0, 0x1e00, 0x1eff), (0, 0x2c60, 0x2c7f), (0, 0xa720, 0xa7ff), (0, 0xab30, 0xab6f),
  (1, 0x400, 0x52f), (1, 0x1c80, 0x1c8f), (1, 0x2de0, 0x2dff), (1, 0xa640, 0xa69f),
  (2, 0x370, 0x3ff), (2, 0x1f00, 0x1fff), (3, 0x531, 0x58f), (4, 0x13a0, 0x13ff), (4, 0xab70, 0xabbf),
]
func scriptOf(_ v: UInt32) -> Int? { SCRIPT_RANGES.first(where: { v >= $0.1 && v <= $0.2 })?.0 }
func mixesAlphabets(_ name: String) -> Bool {
  name.split(separator: " ", omittingEmptySubsequences: false).contains { w in Set(w.unicodeScalars.compactMap { scriptOf($0.value) }).count > 1 }
}
let LOOKALIKE_BY_SCALAR: [UInt32: Unicode.Scalar] = Dictionary(uniqueKeysWithValues: LOOKALIKE.map { ($0.key.unicodeScalars.first!.value, $0.value.unicodeScalars.first!) })
func lookalikeOnly(_ name: String) -> Bool {
  name.split(separator: " ", omittingEmptySubsequences: false).contains { w in !w.isEmpty && w.unicodeScalars.allSatisfy { LOOKALIKE_BY_SCALAR[$0.value] != nil } }
}
func foldName(_ s: String) -> String {
  var out = String.UnicodeScalarView()
  for u in s.unicodeScalars { if let fu = LOOKALIKE_BY_SCALAR[u.value] { out.append(fu) } else { out.append(u) } }
  return String(out)
}
func skeleton(_ s: String) -> String {
  var t = foldName(s).lowercased().replacingOccurrences(of: "0", with: "o")
  for c in ["1", "i", "|"] { t = t.replacingOccurrences(of: c, with: "l") }
  while t.contains("  ") { t = t.replacingOccurrences(of: "  ", with: " ") }
  return t.trimmingCharacters(in: CharacterSet(charactersIn: " "))
}
func isDigit(_ u: Unicode.Scalar) -> Bool { u.properties.generalCategory == .decimalNumber }
let DIGIT_SEP: Set<UInt32> = Set(WS).union([0x2d, 0x2e, 0xb7, 0x2022, 0x5f, 0x2f, 0x3a, 0x2c])
func stripIdLike(_ s: String) -> String {
  let u = Array(s.unicodeScalars); var out = String.UnicodeScalarView(); var i = 0
  while i < u.count {
    if isDigit(u[i]) {
      var j = i; var digits = 1; var lastDigit = i; j += 1
      while j < u.count {
        if isDigit(u[j]) { digits += 1; lastDigit = j; j += 1 } else if DIGIT_SEP.contains(u[j].value) { j += 1 } else { break }
      }
      if digits >= 4 { out.append("…"); i = lastDigit + 1; continue }
    }
    out.append(u[i]); i += 1
  }
  return String(out)
}
func shownName(_ raw: String) -> String {
  let mixed = mixesAlphabets(raw)
  var t = stripIdLike(mixed ? foldName(raw) : raw).replacingOccurrences(of: "·", with: "-").replacingOccurrences(of: "•", with: "-")
  var o = String.UnicodeScalarView(); var space = false
  for x in t.unicodeScalars { if WS.contains(x.value) { space = true } else { if space && !o.isEmpty { o.append(" ") }; space = false; o.append(x) } }
  t = String(o)
  let cps = Array(t.unicodeScalars)
  if cps.count > 32 { var r = String.UnicodeScalarView(); r.append(contentsOf: cps[0..<31]); t = String(r) + "…" }
  if t.isEmpty { t = "Someone" }
  return mixed ? t + MIXED_MARK : lookalikeOnly(raw) ? t + LOOKALIKE_MARK : t
}

func formatId(_ d: String) -> String {
  let ok = d.count >= 8 && d.count <= 12 && d.first != "0" && d.allSatisfy({ $0 >= "0" && $0 <= "9" })
  if !ok { return d }
  var out = ""; var i = 0
  for c in d { if i > 0 && i % 4 == 0 { out += " " }; out.append(c); i += 1 }
  return out
}
func hostLabel(_ h: BS) -> String { h == "claude-code" ? "Claude Code" : h == "codex" ? "Codex" : h.s }
func folderName(_ p: String) -> String { p.split(separator: "/").last.map(String.init) ?? p }
func prefix(_ s: String, _ n: Int) -> String { String(s.utf16.prefix(n)) ?? String(s.prefix(n)) }

func localExpiryDay(_ iso: String) -> String { localExpiryText(iso, exact: false) }
func localExpiryText(_ iso: String, exact: Bool) -> String {
  let fallback = exact ? iso : prefix(iso, 10)
  guard let date = ISO8601DateFormatter.ms.date(from: iso) else { return fallback }
  var calendar = Calendar(identifier: .gregorian)
  calendar.timeZone = .current
  let parts = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
  guard let year = parts.year, let month = parts.month, let day = parts.day else { return fallback }
  func pad(_ n: Int) -> String { n < 10 ? "0\(n)" : String(n) }
  let localDay = "\(year)-\(pad(month))-\(pad(day))"
  if !exact { return localDay }
  guard let hour = parts.hour, let minute = parts.minute, let second = parts.second else { return fallback }
  let ms = iso.dropFirst(20).prefix(3)
  let offset = calendar.timeZone.secondsFromGMT(for: date) / 60
  let magnitude = abs(offset)
  let sign = offset < 0 ? "-" : "+"
  return "\(localDay) \(pad(hour)):\(pad(minute)):\(pad(second)).\(ms) UTC\(sign)\(pad(magnitude / 60)):\(pad(magnitude % 60))"
}

struct Card { var kind, question: String; var rows: [String]; var note, allow: String; var digits: String?; var title: String? = nil; var ticks: [(id: String, label: String)] = [] }
let TITLE_START_OVER = "Start over"
func startOverCard(_ first: Card, ai: String, alikeNote: String, askNote: String) -> Card {
  Card(kind: "start_over", question: "Start over and replace every earlier approval for \(ai) on this computer?",
       rows: ["This replaces every earlier approval for \(ai) on this computer."] + first.rows,
       note: alikeNote + "Every earlier approval for \(ai) on this computer stops being valid. The people listed here get individual Ask approvals. If you did not ask to start over, choose Not now. " + askNote,
       allow: "Start over", digits: nil, title: TITLE_START_OVER)
}

func describe(_ prev: Doc?, _ next: Doc, _ h: Hints) -> (Card?, String?) {
  var h = h
  do {
    var by: [BS: Set<BS>] = [:]
    for g in (prev?.grants ?? []) + next.grants where g.grantee != next.owner { by[BS(skeleton(g.name)), default: []].insert(g.grantee) }
    for ids in by.values where ids.count > 1 { h.lookalike += ids.sorted { $0.bytes.lexicographicallyPrecedes($1.bytes) } }
  }
  func person(_ g: Grant) -> String {
    let id = "Baoboo ID \(formatId(g.digits.s))"
    if g.grantee == next.owner { return "\(id) · You, from your other devices" }
    let k = h.kinds[g.grantee]
    let alike = h.lookalike.contains(g.grantee) ? " (look-alike name)" : ""
    return "\(id) · \(shownName(g.name))\(alike)" + (k == "ai" ? " · AI" : k == "own_ai" ? " · your own AI" : "")
  }
  func who(_ g: Grant) -> String { "\(shownName(g.name)) (\(formatId(g.digits.s)))" }
  func chat(_ c: BS?) -> String {
    guard let c = c else { return "All chats you share" }
    if let n = h.chats[c] { return "Only the chat \"\(cleanHint(n))\"" }
    return "Only one chat"
  }
  func expiry(_ e: BS?, _ exact: Bool = false) -> String {
    guard let e = e else { return "Until you remove it" }
    return "Until \(localExpiryText(e.s, exact: exact))"
  }
  func row(_ g: Grant) -> String { "\(person(g)): \(LEVEL_LABEL[g.level]!), \(BUDGET_LABEL[g.budget]!), \(chat(g.conv)), \(expiry(g.expires))" }
  func widening(_ b: Grant, _ a: Grant) -> [String] {
    var o: [String] = []
    if LEVEL_RANK[a.level]! > LEVEL_RANK[b.level]! { o.append("level") }
    if BUDGET_RANK[a.budget]! > BUDGET_RANK[b.budget]! { o.append("budget") }
    if a.network && !b.network { o.append("tool_network") }
    if b.conv != nil && a.conv != b.conv { o.append("conversation_id") }
    if a.projectDir != b.projectDir { o.append("project_dir") }
    if a.expires != b.expires {
      let fa = a.expires.flatMap { ISO8601DateFormatter.ms.date(from: $0.s) }
      let fb = b.expires.flatMap { ISO8601DateFormatter.ms.date(from: $0.s) }
      if a.expires == nil || (fb != nil && fa != nil && fa! > fb!) { o.append("expires_at") }
    }
    return o
  }
  func changes(_ b: Grant, _ a: Grant) -> [String] {
    let who = person(a); var o: [String] = []
    if b.level != a.level { o.append("\(who): level \(LEVEL_LABEL[b.level]!) → \(LEVEL_LABEL[a.level]!)") }
    if b.budget != a.budget { o.append("\(who): budget \(BUDGET_LABEL[b.budget]!) → \(BUDGET_LABEL[a.budget]!)") }
    if b.conv != a.conv { o.append("\(who): \(chat(b.conv)) → \(chat(a.conv))") }
    if b.expires != a.expires {
      let exact = b.expires != nil && a.expires != nil && localExpiryDay(b.expires!.s) == localExpiryDay(a.expires!.s)
      o.append("\(who): \(expiry(b.expires, exact)) → \(expiry(a.expires, exact))")
    }
    if b.projectDir != a.projectDir { o.append("\(who): project \(b.projectDir) → \(a.projectDir)") }
    return o
  }
  for k in next.devices { guard let pub = unb64url(k.pub), pub.count == 32, keyId(pub) == k.keyId else { return (nil, "device_key") } }
  if next.grants.contains(where: { $0.network }) { return (nil, "tool_network") }
  let ai = (h.ai.map(cleanHint) ?? "").isEmpty ? "your AI" : cleanHint(h.ai!)
  let project = next.source?.projectDir ?? next.grants.first?.projectDir
  if next.grants.contains(where: { $0.projectDir != project }) { return (nil, "project_mixed") }
  var head: [String] = []
  if prev == nil {
    if let n = h.ownerName.map(cleanHint), let i = h.ownerId.map(cleanHint), !n.isEmpty, !i.isEmpty { head.append("You: \(n) · \(formatId(i))") } else { head.append("You: your Baoboo account") }
  }
  head.append("AI: \(ai)")
  if let p = project { head.append("Project: \(folderName(p.s)) (\(p.s))") }
  if let s = next.source { head.append("Conversation: \(hostLabel(s.host)), \(prefix(s.session.s, 8))") }
  let codex = next.source?.host == "codex"
  let alikeNote = (h.lookalike.contains(where: { id in next.grants.contains { $0.grantee == id } }) ? HINT_LOOKALIKE + " " : "")
    + (next.grants.contains(where: { $0.grantee != next.owner && mixesAlphabets($0.name) }) ? HINT_MIXED + " " : "")
    + (next.grants.contains(where: { $0.grantee != next.owner && !mixesAlphabets($0.name) && lookalikeOnly($0.name) }) ? HINT_LOOKALIKE_LETTERS + " " : "")

  let rowsBefore = Dictionary(uniqueKeysWithValues: (prev?.audiences ?? []).map { ($0.id, $0) })
  let rowsNew = next.audiences.filter { rowsBefore[$0.id] == nil }
  for r in next.audiences {
    if r.kind == "group" { guard let n = r.name, !n.isEmpty, sameBytes(cleanHint(n), n) else { return (nil, "group_name") } }
    if let b = rowsBefore[r.id], !sameBytes(b.scope, r.scope) { return (nil, "audience_altered") }
    if let b = rowsBefore[r.id], b.excluded.contains(where: { !r.excluded.contains($0) }) { return (nil, "audience_widened") }
  }
  func rowLabel(_ r: Aud) -> String { r.kind == "group" ? "Everyone in \"\(r.name ?? "")\"" : "Friends of \(ai)" }
  let nextRowIds = Set(next.audiences.map { $0.id })
  let rowsNarrowed = (prev?.audiences ?? []).filter { !nextRowIds.contains($0.id) }.map { "\(rowLabel($0)): no longer allowed" }
    + next.audiences.filter { (rowsBefore[$0.id]?.excluded.count ?? $0.excluded.count) < $0.excluded.count }.map { "\(rowLabel($0)): someone can no longer ask" }
  func audienceCard(_ narrow: [String]) -> (Card?, String?) {
    let groups = rowsNew.filter { $0.kind == "group" }
    if !groups.isEmpty && groups.count != rowsNew.count { return (nil, "too_many") }
    if groups.count > 20 { return (nil, "too_many") }
    let rows = head + narrow
    let priv = "Replies go to the group and draw on a read-only copy."
    if groups.isEmpty { return (Card(kind: "audience_friends", question: "Share this conversation with friends of \(ai)?", rows: rows, note: "Friends you allow can ask. Answers come from a read-only copy on this Mac.", allow: "Share this conversation", digits: nil), nil) }
    if groups.count == 1 {
      let note = "Eligible members in \"\(groups[0].name!)\" can ask \(ai) by mentioning it. \(priv) The AI can read parts of this conversation and its project files. Someone you don't know, in a group you share, may get answers drawn from what was said earlier in this conversation and from the project files \(ai) can read. Likely passwords and keys are blanked out, but we can't spot every secret. Ask leaves the original conversation and project files as they are. Future members can also qualify to ask."
      return (Card(kind: "audience_group", question: "Let this group ask \(ai)?", rows: rows, note: note, allow: "Allow this group", digits: nil), nil)
    }
    let note = "Eligible members in these groups can ask \(ai) by mentioning it. \(priv) The AI can read parts of this conversation and its project files. Someone you don't know, in a group you share, may get answers drawn from what was said earlier in this conversation and from the project files \(ai) can read. Likely passwords and keys are blanked out, but we can't spot every secret. Ask leaves the original conversation and project files as they are. Future members can also qualify to ask."
    return (Card(kind: "audience_groups", question: "Let these \(groups.count) groups ask \(ai)?", rows: rows, note: note, allow: "Allow these groups", digits: nil, ticks: groups.map { (id: $0.id.s, label: "\"\($0.name!)\"") }), nil)
  }
  guard let prev = prev else {
    if !next.devices.isEmpty {
      if next.devices.count != 1 || !next.grants.isEmpty || !rowsNew.isEmpty { return (nil, "first_with_device") }
      let k = next.devices[0], code = deviceCode(k.keyId), name = shownName(k.name)
      let card = Card(kind: "device", question: QUESTION_DEVICE, rows: head + ["Device: \(name)", "Code: \(code)"], note: deviceNote(name, code), allow: "Allow", digits: nil)
      if !next.startOver { return (card, nil) }
      return (Card(kind: "start_over", question: "Start over and replace every earlier approval for \(ai) on this computer?",
                   rows: ["This replaces every earlier approval for \(ai) on this computer."] + card.rows,
                   note: "Allowing this app starts over: every earlier approval for \(ai) on this computer stops being valid. If that's not what you want, choose Not now. " + card.note,
                   allow: "Start over", digits: nil, title: TITLE_START_OVER), nil)
    }
    if !rowsNew.isEmpty { return next.grants.isEmpty ? audienceCard([]) : (nil, "too_many") }
    if next.grants.isEmpty { return (nil, "empty") }
    if next.grants.count > 20 { return (nil, "too_many") }
    if next.grants.contains(where: { $0.level != "ask" || $0.rev != 1 }) { return (nil, "first_above_ask") }
    let n = next.grants.count, only = next.grants[0]
    let askNote = codex ? NOTE_ASK_CODEX : NOTE_ASK
    let q = n == 1 ? (only.grantee == next.owner ? "Let yourself ask \(ai) from your other devices?" : "Let \(who(only)) ask \(ai) about this conversation?") : "Let these \(n) people ask \(ai) about this conversation?"
    let first = Card(kind: "first", question: q, rows: head + next.grants.map(row), note: alikeNote + askNote, allow: n == 1 ? "Allow to ask" : "Allow \(n) to ask", digits: nil)
    return (next.startOver ? startOverCard(first, ai: ai, alikeNote: alikeNote, askNote: askNote) : first, nil)
  }
  if next.ai != prev.ai || next.device != prev.device || next.owner != prev.owner { return (nil, "identity") }
  if next.epoch != prev.epoch + 1 { return (nil, "epoch") }
  let devBefore = Dictionary(uniqueKeysWithValues: prev.devices.map { ($0.keyId, $0) })
  let devAfterIds = Set(next.devices.map { $0.keyId })
  let devAdded = next.devices.filter { devBefore[$0.keyId] == nil }
  let devGone = prev.devices.filter { !devAfterIds.contains($0.keyId) }
  for k in next.devices { if let b = devBefore[k.keyId], b.pub != k.pub || !sameBytes(b.name, k.name) { return (nil, "device_changed") } }
  if !devAdded.isEmpty {
    let sameGrants = prev.grants.map { "\($0.id.s)|\($0.rev)" } == next.grants.map { "\($0.id.s)|\($0.rev)" }
    if devAdded.count > 1 || !devGone.isEmpty || !sameGrants || prev.source != next.source { return (nil, "too_many") }
    let k = devAdded[0], code = deviceCode(k.keyId), name = shownName(k.name)
    return (Card(kind: "device", question: QUESTION_DEVICE, rows: head + ["Device: \(name)", "Code: \(code)"], note: deviceNote(name, code), allow: "Allow", digits: nil), nil)
  }
  let deviceNarrow = devGone.map { "Device \(shownName($0.name)): can no longer give instructions" }
  let before = Dictionary(uniqueKeysWithValues: prev.grants.map { ($0.id, $0) })
  let afterIds = Set(next.grants.map { $0.id })
  let added = next.grants.filter { before[$0.id] == nil }
  let removed = prev.grants.filter { !afterIds.contains($0.id) }
  let changed = next.grants.filter { g in before[g.id].map { !changes($0, g).isEmpty } ?? false }
  for g in changed { let b = before[g.id]!; if b.grantee != g.grantee || b.digits != g.digits || !sameBytes(b.name, g.name) { return (nil, "grantee_changed") } }
  let narrowRows = deviceNarrow + removed.map { "\(person($0)): no longer allowed" } + changed.filter { widening(before[$0.id]!, $0).isEmpty }.flatMap { changes(before[$0.id]!, $0) } + rowsNarrowed
  if !rowsNew.isEmpty {
    if prev.source != next.source || !added.isEmpty { return (nil, "too_many") }
    if changed.contains(where: { !widening(before[$0.id]!, $0).isEmpty }) { return (nil, "too_many") }
    return audienceCard(narrowRows)
  }
  if prev.source != next.source {
    guard let to = next.source else { return (nil, "source_removed") }
    if !added.isEmpty { return (nil, "too_many") }
    for g in changed { if !widening(before[g.id]!, g).filter({ $0 != "project_dir" }).isEmpty { return (nil, "too_many") } }
    let kept = next.grants.count
    var rows = head
    if let from = prev.source {
      rows.append("Conversation: \(hostLabel(from.host)), \(prefix(from.session.s, 8)) → \(hostLabel(to.host)), \(prefix(to.session.s, 8))")
      if from.projectDir != to.projectDir { rows.append("Project: \(from.projectDir) → \(to.projectDir)") }
    }
    rows.append("\(kept) \(kept == 1 ? "person keeps" : "people keep") their level")
    rows += next.grants.filter { $0.level != "ask" }.map(row) + narrowRows
    return (Card(kind: "source", question: "Share this conversation instead?", rows: rows, note: NOTE_SOURCE, allow: "Share this conversation", digits: nil), nil)
  }
  var big: [(Grant, Grant?)] = added.filter { $0.level != "ask" }.map { ($0, nil) }
  big += changed.filter { !widening(before[$0.id]!, $0).isEmpty }.map { ($0, before[$0.id]) }
  let asks = added.filter { $0.level == "ask" }
  if big.count > 1 || (big.count == 1 && !asks.isEmpty) { return (nil, "too_many") }
  if asks.count > 20 { return (nil, "too_many") }
  if big.isEmpty {
    if asks.isEmpty {
      if narrowRows.isEmpty { return (nil, "no_change") }
      return (Card(kind: "narrow", question: "Save these changes for \(ai)?", rows: head + narrowRows, note: NOTE_NARROW, allow: "Save", digits: nil), nil)
    }
    let n = asks.count, only = asks[0]
    let q = n == 1 ? (only.grantee == next.owner ? "Let yourself ask \(ai) from your other devices?" : "Let \(who(only)) ask \(ai) about this conversation?") : "Let these \(n) people ask \(ai) about this conversation?"
    return (Card(kind: "add", question: q, rows: head + asks.map(row) + narrowRows, note: alikeNote + (codex ? NOTE_ASK_CODEX : NOTE_ASK), allow: n == 1 ? "Allow to ask" : "Allow \(n) to ask", digits: nil), nil)
  }
  let (g, from) = big[0]
  let me = g.grantee == next.owner
  let rows = head + (from != nil ? changes(from!, g) : [row(g)]) + narrowRows
  let fromLevel = from?.level ?? "ask"
  if LEVEL_RANK[g.level]! > LEVEL_RANK[fromLevel]! && !LEVELS_OFFERED.contains(g.level) { return (nil, "level_not_offered") }
  if g.level == "codrive" && fromLevel != "codrive" {
    if next.source == nil { return (nil, "codrive_without_session") }
    let consent = me ? NOTE_CODRIVE_SELF : NOTE_CODRIVE.replacingOccurrences(of: "{name}", with: shownName(g.name)).replacingOccurrences(of: "{id}", with: formatId(g.digits.s))
    return (Card(kind: "codrive", question: me ? "Co-drive this conversation from your other devices?" : "Let \(who(g)) co-drive your live conversation?", rows: rows,
                 note: alikeNote + consent + " " + NOTE_CODRIVE_SESSION, allow: "Allow Co-drive", digits: g.digits.s), nil)
  }
  if g.level == "sandbox" && fromLevel == "ask" {
    return (Card(kind: "sandbox", question: "Let \(me ? "yourself" : who(g)) work in a separate copy of \(project.map { folderName($0.s) } ?? "this project")?", rows: rows,
                 note: alikeNote + NOTE_SANDBOX.replacingOccurrences(of: "{name}", with: me ? "you" : shownName(g.name)), allow: "Allow separate copy", digits: g.digits.s), nil)
  }
  return (Card(kind: "widen", question: me ? "Change what you can use from your other devices?" : "Change what \(who(g)) can use?", rows: rows,
               note: alikeNote + NOTE_WIDEN, allow: "Allow change", digits: g.digits.s), nil)
}
extension ISO8601DateFormatter {
  static let ms: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
}

let PKCS8_PREFIX: [UInt8] = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]
func b64url(_ d: Data) -> String { d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") }
func unb64url(_ s: String) -> Data? {
  var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  while t.count % 4 != 0 { t += "=" }
  return Data(base64Encoded: t)
}
func keyId(_ pub: Data) -> String { SHA256.hash(data: pub).prefix(16).map { String(format: "%02x", $0) }.joined() }
func keyPath(_ dir: String) -> String { (dir as NSString).appendingPathComponent("approval.key") }
func loadKey(_ dir: String) -> Curve25519.Signing.PrivateKey? {
  let p = keyPath(dir)
  guard let attrs = try? FileManager.default.attributesOfItem(atPath: p), let perm = attrs[.posixPermissions] as? NSNumber, perm.intValue & 0o077 == 0,
        let d = FileManager.default.contents(atPath: p), let s = String(data: d, encoding: .utf8),
        let j = try? parseJ(s.trimmingCharacters(in: .whitespacesAndNewlines)), case .obj(let m) = j,
        case .str(let der)? = m["pkcs8"], let raw = unb64url(der), raw.count == 48, Array(raw.prefix(16)) == PKCS8_PREFIX else { return nil }
  return try? Curve25519.Signing.PrivateKey(rawRepresentation: raw.suffix(32))
}
func keyFilePresent(_ dir: String) -> Bool { var st = stat(); return lstat(keyPath(dir), &st) == 0 }
func createKey(_ dir: String, _ k: Curve25519.Signing.PrivateKey = Curve25519.Signing.PrivateKey()) -> Curve25519.Signing.PrivateKey? {
  try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
  let fd = open(keyPath(dir), O_WRONLY | O_CREAT | O_EXCL, 0o600)
  if fd < 0 { return nil }
  let body = "{\"alg\":\"ed25519\",\"pkcs8\":\"\(b64url(Data(PKCS8_PREFIX) + k.rawRepresentation))\",\"v\":1}\n"
  let bytes = Array(body.utf8)
  let ok = write(fd, bytes, bytes.count) == bytes.count && fsync(fd) == 0
  close(fd)
  if !ok { return nil }
  let pub = (dir as NSString).appendingPathComponent("approval.pub")
  guard FileManager.default.createFile(atPath: pub, contents: (b64url(k.publicKey.rawRepresentation) + "\n").data(using: .utf8), attributes: [.posixPermissions: 0o644]) else { return nil }
  return k
}

let ROSTER_PREFIX = "baoboo-roster-allow/v1\n"
let ROSTER_PAGE_MAX = 20
func describeRoster(_ text: String) throws -> Card {
  let j = try parseJ(text)
  guard sameBytes(try canon(j), text) else { throw Bad(why: "doc_not_canonical") }
  let m = try obj(j, req: ["v", "kind", "ai_id", "ai_baoboo_id", "device_id", "prompt_id", "reason", "friends"], opt: ["ai_name", "more"])
  guard case .int(1)? = m["v"], sameBytes(try str(m["kind"]), "roster_allow") else { throw Bad(why: "kind") }
  _ = try str(m["ai_id"]); _ = try str(m["device_id"]); _ = try str(m["prompt_id"])
  let reason = try str(m["reason"])
  guard sameBytes(reason, "initial") || sameBytes(reason, "new_friends") else { throw Bad(why: "reason") }
  let aiId = formatId(try str(m["ai_baoboo_id"]))
  let ai: String = m["ai_name"] != nil ? "\(shownName(try str(m["ai_name"]))) (\(aiId))" : "your AI \(aiId)"
  guard case .arr(let fa)? = m["friends"], !fa.isEmpty, fa.count <= ROSTER_PAGE_MAX else { throw Bad(why: "friends") }
  var rows: [String] = []
  var first = ""
  for f in fa {
    let fm = try obj(f, req: ["actor_id", "baoboo_id", "name", "kind"], opt: ["own", "lookalike"])
    _ = try str(fm["actor_id"])
    let kind = try str(fm["kind"])
    guard sameBytes(kind, "person") || sameBytes(kind, "ai") else { throw Bad(why: "friend_kind") }
    let own = fm["own"] != nil ? try bool(fm["own"]) : false
    let alike = fm["lookalike"] != nil ? try bool(fm["lookalike"]) : false
    let who = "\(shownName(try str(fm["name"]))) (\(formatId(try str(fm["baoboo_id"]))))"
    if first.isEmpty { first = who }
    rows.append(who + (own ? " · your own AI" : sameBytes(kind, "ai") ? " · AI" : "") + (alike ? " · looks like another friend's name" : ""))
  }
  var more: Int64 = 0
  if m["more"] != nil { more = try int(m["more"]); guard more >= 0 else { throw Bad(why: "more") } }
  let q = fa.count == 1 ? "Let \(first) send messages to \(ai)?" : "Let these \(fa.count) send messages to \(ai)?"
  var note = "They can then send messages to the conversation you shared with this AI. Nobody gets more than that."
  if more > 0 { note += more == 1 ? " 1 more friend is asked about next." : " \(more) more friends are asked about next." }
  return Card(kind: "roster", question: q, rows: rows, note: note, allow: "Allow", digits: nil)
}

let REPIN_PREFIX = "baoboo-approver-repin/v1\n"
func fingerprint(_ keyIdHex: String) -> String {
  var out: [String] = []
  var cur = ""
  for c in keyIdHex { cur.append(c); if cur.count == 4 { out.append(cur); cur = "" } }
  if !cur.isEmpty { out.append(cur) }
  return out.joined(separator: " ")
}
let REPIN_WHY: [BS: String] = [
  "key_lost": "This computer's approval key is missing (deleted, or a backup was restored).",
  "key_changed": "This computer's approval key is not the one Baoboo trusted before.",
  "pin_conflict": "Baoboo's records of the trusted approval key do not agree.",
]
func describeRepin(_ text: String, newKey: Data?) throws -> Card {
  let j = try parseJ(text)
  guard sameBytes(try canon(j), text) else { throw Bad(why: "doc_not_canonical") }
  let m = try obj(j, req: ["v", "kind", "ai_id", "ai_baoboo_id", "device_id", "prompt_id", "reason"], opt: ["ai_name", "old_key_id"])
  guard case .int(1)? = m["v"], sameBytes(try str(m["kind"]), "approver_repin") else { throw Bad(why: "kind") }
  var oldId: String? = nil
  if m["old_key_id"] != nil {
    let o = try str(m["old_key_id"])
    guard o.utf8.count == 32, o.utf8.allSatisfy({ ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }) else { throw Bad(why: "old_key_id") }
    oldId = o
  }
  _ = try str(m["ai_id"]); _ = try str(m["device_id"]); _ = try str(m["prompt_id"])
  guard let why = REPIN_WHY[try bs(m["reason"])] else { throw Bad(why: "reason") }
  let aiId = formatId(try str(m["ai_baoboo_id"]))
  let ai: String = m["ai_name"] != nil ? "\(shownName(try str(m["ai_name"]))) (\(aiId))" : "your AI \(aiId)"
  let q = "Trust this computer's approval key for \(ai) from now on?"
  let note = "Only allow this if you just started the repair yourself with baoboo allow --repair-key. This trusts the current key for approvals on this Mac."
  let newRow = newKey.map { "Key to trust: \(fingerprint(keyId($0)))" } ?? "Key to trust: a new key, made when you click"
  let oldRow = oldId.map { "Key trusted until now: \(fingerprint($0))" } ?? "Key trusted until now: none recorded"
  return Card(kind: "repin", question: q, rows: [why, newRow, oldRow], note: note, allow: "Trust this key", digits: nil)
}

let TEAM_PREFIX = "baoboo-team/v1\n"
let TEAM_TITLE = "My team"
let TEAM_ROWS_SHOWN_MAX = 40
let TEAM_MODE_LABEL: [BS: String] = ["plan": "read only", "default": "read and answer only", "acceptEdits": "may edit files in its own folder, no commands"]
let TEAM_MODE_RANK: [BS: Int] = ["plan": 0, "default": 1, "acceptEdits": 2]
let NOTE_RECONFIRM = "Nothing is added or widened: this confirms the same team again, so all its AIs carry the same list."
let NOTE_TEAM = "Each line lets the first AI hand work to the second. Anything one of these AIs reads can make it hand work to the others. They work in a copy of their own conversation, confined to their own folder, and only for work you start in a conversation on this computer. Your friends and your posts from your phone or the web never start team work."
let TEAM_DOC_REQ: Set<String> = ["v", "ai_id", "device_id", "owner_id", "computer_id", "epoch", "folded_rev_seq", "issued_at", "approvers", "team", "team_set"]
let TEAM_ROW_REQ: Set<String> = ["grant_id", "rev", "kind", "origin", "team_id", "grantee", "grantee_baoboo_id", "grantee_name", "grantee_owner_id",
                                 "grantee_device_id", "computer_id", "max_hops", "handovers_per_day", "extra_reads", "issued_at", "issued_epoch", "permission_mode"]
let TEAM_ROW_IDENTITY = ["kind", "origin", "team_id", "grantee", "grantee_baoboo_id", "grantee_name", "grantee_owner_id", "grantee_device_id", "computer_id"]
struct TeamRow {
  let raw: [String: J]
  let id, grantee, digits, teamId: BS
  let name: String
  let hops, perDay: Int64
  let reads: [String]
  let expires, mode: BS?
}
struct TeamDoc {
  let ai, device, owner, computer: BS
  let epoch: Int64
  let rows: [TeamRow]
  let approvers: [(keyId: String, pub: String)]
  let approversCanon: String
  let setCanon: String?, setDigest: String?
  let setMembers: [(ai: BS, device: BS)]
}
func parseTeamDoc(_ text: String) throws -> TeamDoc {
  let j = try parseJ(text)
  guard sameBytes(try canon(j), text) else { throw Bad(why: "not_canonical") }
  let m = try obj(j, req: TEAM_DOC_REQ)
  guard try int(m["v"]) == 1 else { throw Bad(why: "version") }
  let owner = try bs(m["owner_id"]), computer = try bs(m["computer_id"]), ai = try bs(m["ai_id"])
  guard case .arr(let ta)? = m["team"] else { throw Bad(why: "team") }
  var rows: [TeamRow] = []
  for r in ta {
    let o = try obj(r, req: TEAM_ROW_REQ, opt: ["expires_at"])
    guard try bs(o["kind"]) == "team", try bs(o["origin"]) == "local_owner" else { throw Bad(why: "row_kind") }
    guard try bs(o["grantee_owner_id"]) == owner else { throw Bad(why: "row_owner") }
    guard try bs(o["computer_id"]) == computer else { throw Bad(why: "row_computer") }
    guard try bs(o["grantee"]) != ai else { throw Bad(why: "row_self") }
    let hops = try int(o["max_hops"]), perDay = try int(o["handovers_per_day"])
    guard hops >= 1, hops <= 3, perDay >= 1, perDay <= 100 else { throw Bad(why: "row_limits") }
    guard case .arr(let ra)? = o["extra_reads"], ra.count <= 16 else { throw Bad(why: "row_reads") }
    let reads = try ra.map { try str($0) }
    var mode: BS? = nil
    if o["permission_mode"] != nil {
      mode = try bs(o["permission_mode"])
      guard TEAM_MODE_RANK[mode!] != nil else { throw Bad(why: "row_mode") }
    }
    _ = try int(o["rev"]); _ = try int(o["issued_epoch"]); _ = try str(o["issued_at"])
    rows.append(TeamRow(raw: o, id: try bs(o["grant_id"]), grantee: try bs(o["grantee"]), digits: try bs(o["grantee_baoboo_id"]),
                        teamId: try bs(o["team_id"]), name: try str(o["grantee_name"]), hops: hops, perDay: perDay, reads: reads,
                        expires: o["expires_at"] == nil ? nil : try bs(o["expires_at"]), mode: mode))
  }
  guard case .arr(let aa)? = m["approvers"], !aa.isEmpty else { throw Bad(why: "approvers") }
  var aps: [(keyId: String, pub: String)] = []
  for a in aa {
    let o = try obj(a, req: ["key_id", "alg", "public_key", "kind", "added_epoch"])
    _ = try str(o["alg"]); _ = try str(o["kind"]); _ = try int(o["added_epoch"])
    aps.append((keyId: try str(o["key_id"]), pub: try str(o["public_key"])))
  }
  var setCanon: String? = nil, setDigest: String? = nil
  var setMembers: [(ai: BS, device: BS)] = []
  if let s = m["team_set"] {
    let so = try obj(s, req: ["digest", "members"])
    guard case .arr(let ma)? = so["members"] else { throw Bad(why: "team_set") }
    for x in ma {
      let xo = try obj(x, req: ["ai_id", "device_id"])
      setMembers.append((ai: try bs(xo["ai_id"]), device: try bs(xo["device_id"])))
    }
    setCanon = try canon(s); setDigest = try str(so["digest"])
  }
  _ = try int(m["folded_rev_seq"]); _ = try str(m["issued_at"])
  return TeamDoc(ai: ai, device: try bs(m["device_id"]), owner: owner, computer: computer, epoch: try int(m["epoch"]), rows: rows,
                 approvers: aps, approversCanon: try canon(m["approvers"]!), setCanon: setCanon, setDigest: setDigest, setMembers: setMembers)
}
func lessBytes(_ a: BS, _ b: BS) -> Bool { Array(a.s.utf16).lexicographicallyPrecedes(Array(b.s.utf16)) }
func teamSetDigest(_ docs: [TeamDoc]) throws -> String {
  let members: [J] = docs.sorted { lessBytes($0.ai, $1.ai) }.map { d in
    .obj(["ai_id": .str(d.ai.s), "device_id": .str(d.device.s), "team": .arr(d.rows.sorted { lessBytes($0.id, $1.id) }.map { .obj($0.raw) })])
  }
  let text = try canon(.obj(["v": .int(1), "members": .arr(members)]))
  return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}
struct TeamHints { var names: [BS: String] = [:], ids: [BS: String] = [:] }
func teamHints(_ j: J?) -> TeamHints {
  var h = TeamHints()
  guard case .obj(let m)? = j else { return h }
  if case .obj(let k)? = m["ai_names"] { for (a, v) in k { if case .str(let s) = v { h.names[BS(a)] = s } } }
  if case .obj(let k)? = m["ai_baoboo_ids"] { for (a, v) in k { if case .str(let s) = v { h.ids[BS(a)] = s } } }
  return h
}
func checkTeamSet(_ members: [(prev: TeamDoc?, next: TeamDoc)]) throws {
  let first = members[0].next
  var ais = Set<BS>(), teams = Set<BS>()
  for (prev, next) in members {
    guard next.owner == first.owner else { throw Bad(why: "owner_mixed") }
    guard next.computer == first.computer else { throw Bad(why: "computer_mixed") }
    guard !ais.contains(next.ai) else { throw Bad(why: "ai_twice") }
    ais.insert(next.ai)
    for r in next.rows { teams.insert(r.teamId) }
    if let p = prev {
      guard p.ai == next.ai, p.device == next.device, p.owner == next.owner, p.computer == next.computer else { throw Bad(why: "identity") }
      guard next.epoch == p.epoch + 1 else { throw Bad(why: "epoch") }
      guard sameBytes(p.approversCanon, next.approversCanon) else { throw Bad(why: "approvers_changed") }
      var before: [BS: TeamRow] = [:]
      for r in p.rows { before[r.id] = r }
      for r in next.rows {
        if let b = before[r.id] {
          for f in TEAM_ROW_IDENTITY { guard sameBytes(try canon(b.raw[f]!), try canon(r.raw[f]!)) else { throw Bad(why: "grantee_changed") } }
        }
      }
    }
  }
  if teams.count > 1 { throw Bad(why: "team_mixed") }
  if members.contains(where: { $0.next.setCanon != nil }) {
    guard let s0 = members[0].next.setCanon, members.allSatisfy({ $0.next.setCanon.map { sameBytes($0, s0) } ?? false }) else { throw Bad(why: "team_set_mixed") }
    let listed = Set(members[0].next.setMembers.map { BS($0.ai.s + "|" + $0.device.s) })
    let have = Set(members.map { BS($0.next.ai.s + "|" + $0.next.device.s) })
    guard listed.count == members[0].next.setMembers.count, listed.count == have.count, have.isSubset(of: listed) else { throw Bad(why: "team_set_members") }
    guard sameBytes(try teamSetDigest(members.map { $0.next }), members[0].next.setDigest ?? "") else { throw Bad(why: "team_set_digest") }
  }
}
func describeTeam(_ members: [(prev: TeamDoc?, next: TeamDoc)], _ h: TeamHints) throws -> Card {
  if members.isEmpty { throw Bad(why: "empty") }
  try checkTeamSet(members)
  var signed: [BS: TeamRow] = [:]
  for m in members { for r in m.next.rows where signed[r.grantee] == nil { signed[r.grantee] = r } }
  for m in members { for r in m.prev?.rows ?? [] where signed[r.grantee] == nil { signed[r.grantee] = r } }
  func label(_ ai: BS) -> String {
    if let r = signed[ai] { return "\(shownName(r.name)) (\(formatId(r.digits.s)))" }
    let n = h.names[ai].map(cleanHint) ?? "", i = h.ids[ai].map(cleanHint) ?? ""
    if !n.isEmpty && !i.isEmpty { return "\(n) (\(formatId(i)))" }
    if !n.isEmpty { return n }
    if !i.isEmpty { return "your AI \(formatId(i))" }
    return "your AI"
  }
  func expiry(_ e: BS?) -> String { e == nil ? "until you remove it" : "until \(localExpiryDay(e!.s))" }
  func fields(_ r: TeamRow) -> String {
    "up to \(r.hops) \(r.hops == 1 ? "step" : "steps") in a chain, up to \(r.perDay) hand-\(r.perDay == 1 ? "over" : "overs") a day, \(expiry(r.expires))"
      + (r.mode != nil ? ", \(TEAM_MODE_LABEL[r.mode!]!)" : "") + (r.reads.isEmpty ? "" : ", may also read \(r.reads.joined(separator: ", "))")
  }
  func pair(_ r: TeamRow, _ d: TeamDoc) -> String { "\(label(r.grantee)) → \(label(d.ai))" }
  func widens(_ b: TeamRow, _ a: TeamRow) -> Bool {
    if a.hops > b.hops || a.perDay > b.perDay || a.reads.contains(where: { p in !b.reads.contains(where: { sameBytes($0, p) }) }) { return true }
    if let be = b.expires { if a.expires == nil || lessBytes(be, a.expires!) { return true } }
    return TEAM_MODE_RANK[a.mode ?? "acceptEdits"]! > TEAM_MODE_RANK[b.mode ?? "acceptEdits"]!
  }
  var names: [String] = []
  var seen = Set<BS>()
  func see(_ ai: BS) { if !seen.contains(ai) { seen.insert(ai); names.append(label(ai)) } }
  for m in members { see(m.next.ai); for r in m.next.rows { see(r.grantee) } }
  var rows: [String] = []
  var first = true, wider = false
  var changes = 0, unchanged = 0
  var firstAdded: (String, String)? = nil
  for (prev, next) in members {
    if prev != nil { first = false }
    var before: [BS: TeamRow] = [:]
    for r in prev?.rows ?? [] { before[r.id] = r }
    let after = Set(next.rows.map { $0.id })
    for r in next.rows {
      if let b = before[r.id] {
        if !sameBytes(fields(b), fields(r)) {
          rows.append("\(pair(r, next)): \(fields(b)) → \(fields(r))")
          if widens(b, r) { wider = true }
          changes += 1
        } else { unchanged += 1 }
      } else {
        if firstAdded == nil { firstAdded = (label(r.grantee), label(next.ai)) }
        rows.append("\(pair(r, next)): \(fields(r))")
        wider = true
        changes += 1
      }
    }
    for b in prev?.rows ?? [] where !after.contains(b.id) { rows.append("\(pair(b, next)): no longer allowed"); changes += 1 }
  }
  if first && changes == 0 { throw Bad(why: "empty") }
  let setChanged = members.contains(where: { m in m.prev.map { !sameBytes($0.setCanon ?? "", m.next.setCanon ?? "") } ?? false })
  if changes == 0 && setChanged {
    return Card(kind: "team_reconfirm", question: "Confirm your team again?",
                rows: ["Team: \(names.joined(separator: ", "))"] + (unchanged > 0 ? ["\(unchanged) \(unchanged == 1 ? "line stays" : "lines stay") as before"] : []),
                note: NOTE_RECONFIRM, allow: "Save", digits: nil, title: TEAM_TITLE)
  }
  if changes == 0 { throw Bad(why: "no_change") }
  if changes > TEAM_ROWS_SHOWN_MAX { throw Bad(why: "too_many") }
  let head = ["Team: \(names.joined(separator: ", "))"]
  let tail = unchanged > 0 ? ["\(unchanged) other \(unchanged == 1 ? "line stays" : "lines stay") as before"] : []
  if first {
    let q = changes == 1 && firstAdded != nil ? "Let \(firstAdded!.0) hand work to \(firstAdded!.1) on this computer?" : "Let these AIs hand work to each other on this computer?"
    return Card(kind: "team_first", question: q, rows: head + rows, note: NOTE_TEAM, allow: "Allow team", digits: nil, title: TEAM_TITLE)
  }
  if wider {
    return Card(kind: "team_widen", question: "Change what your AIs can hand to each other?", rows: head + rows + tail, note: NOTE_TEAM, allow: "Allow change", digits: nil, title: TEAM_TITLE)
  }
  return Card(kind: "team_narrow", question: "Save these changes to your team?", rows: head + rows + tail, note: NOTE_NARROW, allow: "Save", digits: nil, title: TEAM_TITLE)
}
func describeTeamRequest(_ m: [String: J]) throws -> Card {
  guard case .arr(let ma)? = m["members"] else { throw Bad(why: "members") }
  var docs: [(prev: TeamDoc?, next: TeamDoc)] = []
  for x in ma {
    guard case .obj(let mm) = x else { throw Bad(why: "members") }
    let prev: TeamDoc? = mm["prev_doc"] != nil ? try parseTeamDoc(try str(mm["prev_doc"])) : nil
    docs.append((prev: prev, next: try parseTeamDoc(try str(mm["next_doc"]))))
  }
  return try describeTeam(docs, teamHints(m["hints"]))
}
struct TeamMemberPrepared { let keyDir: String; let nextText: String; let pub: Curve25519.Signing.PublicKey }
func prepareTeam(_ m: [String: J], keys: KeyStore) throws -> (Card, [TeamMemberPrepared]) {
  guard case .arr(let ma)? = m["members"] else { throw Bad(why: "members") }
  var docs: [(prev: TeamDoc?, next: TeamDoc)] = []
  var out: [TeamMemberPrepared] = []
  var dirs = Set<BS>()
  for x in ma {
    guard case .obj(let mm) = x else { throw Bad(why: "members") }
    let keyDir = try str(mm["key_dir"])
    var fst = stat()
    guard stat(keyDir, &fst) == 0 else { throw Bad(why: "no_key") }
    let ident = "\(fst.st_dev):\(fst.st_ino)"
    guard !dirs.contains(BS(ident)) else { throw Bad(why: "same_folder") }
    dirs.insert(BS(ident))
    let st = keys.state(keyDir)
    guard let pub = readablePub(st) else { throw Bad(why: "no_key") }
    let raw = pub.rawRepresentation, kid = keyId(raw), pb = b64url(raw)
    var prev: TeamDoc? = nil
    if case .obj(let pm)? = mm["prev"] {
      let pdoc = try str(pm["doc"])
      let sig = try obj(pm["sig"]!, req: ["key_id", "alg", "sig"])
      let p = try parseTeamDoc(pdoc)
      guard sameBytes(try str(sig["alg"]), "ed25519"), sameBytes(try str(sig["key_id"]), kid),
            p.approvers.contains(where: { sameBytes($0.keyId, kid) && sameBytes($0.pub, pb) }),
            let sd = unb64url(try str(sig["sig"])), pub.isValidSignature(sd, for: Data((TEAM_PREFIX + pdoc).utf8)) else { throw Bad(why: "prev_not_signed_by_this_key") }
      prev = p
    }
    let nextText = try str(mm["next_doc"])
    let next = try parseTeamDoc(nextText)
    guard next.approvers.contains(where: { sameBytes($0.keyId, kid) && sameBytes($0.pub, pb) }) else { throw Bad(why: "key_not_an_approver") }
    docs.append((prev: prev, next: next))
    out.append(TeamMemberPrepared(keyDir: keyDir, nextText: nextText, pub: pub))
  }
  return (try describeTeam(docs, teamHints(m["hints"])), out)
}
func signTeam(_ ms: [TeamMemberPrepared], _ dwell: Int, _ nonce: String, _ keys: KeyStore) -> [String: Any] {
  var docs: [[String: Any]] = []
  for x in ms {
    guard let k = keys.signer(x.keyDir, create: false, expect: x.pub, preset: nil),
          let sig = try? k.signature(for: Data((TEAM_PREFIX + x.nextText).utf8)) else { return denial(nonce) }
    docs.append(["doc": x.nextText, "sig": ["key_id": keyId(k.publicKey.rawRepresentation), "alg": "ed25519", "sig": b64url(sig)]])
  }
  return ["nonce": nonce, "decision": "allow", "docs": docs, "dwell_ms": dwell]
}

enum FieldType { case version, nonce, string, timeout, prevOrNull, hints, decision, op(String), members, describeMembers, teamHints }
let ENVELOPE: [String: [String: (FieldType, Bool)]] = [
  "approve": ["v": (.version, true), "op": (.op("approve"), true), "nonce": (.nonce, true), "key_dir": (.string, true),
              "prev": (.prevOrNull, true), "next_doc": (.string, true), "hints": (.hints, true), "timeout_s": (.timeout, true)],
  "roster": ["v": (.version, true), "op": (.op("roster"), true), "nonce": (.nonce, true), "key_dir": (.string, true),
             "doc": (.string, true), "timeout_s": (.timeout, true)],
  "describe": ["v": (.version, true), "op": (.op("describe"), true), "nonce": (.string, false), "prev_doc": (.string, false),
               "next_doc": (.string, true), "hints": (.hints, false)],
  "describe_roster": ["v": (.version, true), "op": (.op("describe_roster"), true), "nonce": (.string, false), "doc": (.string, true)],
  "public_key": ["v": (.version, true), "op": (.op("public_key"), true), "nonce": (.string, false), "key_dir": (.string, true)],
  "check": ["v": (.version, true), "op": (.op("check"), true), "nonce": (.string, false), "line": (.string, true), "decision": (.decision, false)],
  "repin": ["v": (.version, true), "op": (.op("repin"), true), "nonce": (.nonce, true), "key_dir": (.string, true),
            "doc": (.string, true), "timeout_s": (.timeout, true)],
  "describe_repin": ["v": (.version, true), "op": (.op("describe_repin"), true), "nonce": (.string, false), "doc": (.string, true),
                     "key_dir": (.string, false)],
  "team": ["v": (.version, true), "op": (.op("team"), true), "nonce": (.nonce, true), "members": (.members, true),
           "hints": (.teamHints, true), "timeout_s": (.timeout, true)],
  "describe_team": ["v": (.version, true), "op": (.op("describe_team"), true), "nonce": (.string, false),
                    "members": (.describeMembers, true), "hints": (.teamHints, false)],
]
let HINT_STRINGS: Set<String> = ["ai_name", "owner_name", "owner_baoboo_id"]
func checkHints(_ j: J) throws {
  guard case .obj(let m) = j else { throw Bad(why: "hints") }
  for (k, v) in m {
    if HINT_STRINGS.contains(k) { guard case .str = v else { throw Bad(why: "hints.\(k)") }; continue }
    switch (k, v) {
    case ("kinds", .obj(let o)):
      for (_, x) in o { guard case .str(let s) = x, sameBytes(s, "ai") || sameBytes(s, "own_ai") else { throw Bad(why: "hints.kinds") } }
    case ("chats", .obj(let o)):
      for (_, x) in o { guard case .str = x else { throw Bad(why: "hints.chats") } }
    case ("lookalike", .arr(let a)):
      for x in a { guard case .str = x else { throw Bad(why: "hints.lookalike") } }
    default: throw Bad(why: "hints.\(k)")
    }
  }
}
func checkField(_ t: FieldType, _ v: J, _ name: String) throws {
  switch (t, v) {
  case (.version, .int(2)): return
  case (.op(let want), .str(let s)) where sameBytes(s, want): return
  case (.nonce, .str(let s)) where !s.isEmpty: return
  case (.string, .str): return
  case (.timeout, .int(let n)) where n >= 1 && n <= 600: return
  case (.decision, .str(let s)) where sameBytes(s, "allow") || sameBytes(s, "not_now") || sameBytes(s, "timeout") || sameBytes(s, "allow_key_replaced") || sameBytes(s, "allow_second_key_replaced") || sameBytes(s, "allow_untick_first") || sameBytes(s, "caller_other_team") || sameBytes(s, "caller_same_team") || sameBytes(s, "allow_early") || sameBytes(s, "caller_eval") || sameBytes(s, "caller_node_env") || sameBytes(s, "caller_other_script") || sameBytes(s, "caller_measure"): return
  case (.prevOrNull, .null): return
  case (.prevOrNull, .obj(let m)):
    guard m.count == 2, case .str? = m["doc"], case .obj(let sig)? = m["sig"], sig.count == 3,
          case .str? = sig["key_id"], case .str? = sig["alg"], case .str? = sig["sig"] else { throw Bad(why: name) }
    return
  case (.hints, _): try checkHints(v)
  case (.members, .arr(let a)) where a.count >= 1 && a.count <= 8:
    for x in a {
      guard case .obj(let o) = x, o.count == 3, case .str? = o["key_dir"], case .str? = o["next_doc"], let p = o["prev"] else { throw Bad(why: name) }
      try checkField(.prevOrNull, p, name)
    }
  case (.describeMembers, .arr(let a)) where a.count >= 1 && a.count <= 8:
    for x in a {
      guard case .obj(let o) = x, case .str? = o["next_doc"] else { throw Bad(why: name) }
      for (k, v) in o where !sameBytes(k, "next_doc") { guard sameBytes(k, "prev_doc"), case .str = v else { throw Bad(why: name) } }
    }
  case (.teamHints, .obj(let o)):
    for (k, v) in o {
      guard sameBytes(k, "ai_names") || sameBytes(k, "ai_baoboo_ids"), case .obj(let mm) = v else { throw Bad(why: "hints.\(k)") }
      for (_, x) in mm { guard case .str = x else { throw Bad(why: "hints.\(k)") } }
    }
  default: throw Bad(why: name)
  }
}
func checkEnvelope(_ m: [String: J]) throws -> String {
  guard case .str(let op)? = m["op"], let fields = ENVELOPE[op] else { throw Bad(why: "op") }
  for k in m.keys where fields[k] == nil { throw Bad(why: "unknown_field:\(k)") }
  for (k, (t, required)) in fields {
    guard let v = m[k] else { if required { throw Bad(why: "missing:\(k)") }; continue }
    try checkField(t, v, k)
  }
  return op
}
func readRequest(_ line: String) throws -> [String: J] {
  guard line.utf8.count < 1_048_576 else { throw Bad(why: "size") }
  guard !line.contains("\n") && !line.contains("\r") else { throw Bad(why: "line") }
  guard case .obj(let m) = try parseJ(line) else { throw Bad(why: "object") }
  return m
}

func answerText(_ o: [String: Any]) -> String {
  guard let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes]), let s = String(data: d, encoding: .utf8) else {
    return "{\"decision\":\"deny\",\"nonce\":\"\"}"
  }
  return s
}
func denial(_ nonce: String) -> [String: Any] { ["nonce": nonce, "decision": "deny"] }
func allowAnswer(_ nonce: String, _ doc: String, _ dwell: Int, _ k: Curve25519.Signing.PrivateKey, _ sig: Data) -> [String: Any] {
  ["nonce": nonce, "decision": "allow", "doc": doc, "dwell_ms": dwell,
   "sig": ["key_id": keyId(k.publicKey.rawRepresentation), "alg": "ed25519", "sig": b64url(sig)]]
}
func cardJSON(_ c: Card) -> [String: Any] {
  var o: [String: Any] = ["kind": c.kind, "question": c.question, "rows": c.rows, "note": c.note, "allow": c.allow]
  if let d = c.digits { o["confirm_digits"] = d }
  if let t = c.title { o["title"] = t }
  if !c.ticks.isEmpty { o["ticks"] = c.ticks.map { ["id": $0.id, "label": $0.label] } }
  return o
}

func hints(_ j: J?) -> Hints {
  var h = Hints()
  guard case .obj(let m)? = j else { return h }
  if case .str(let s)? = m["ai_name"] { h.ai = s }
  if case .str(let s)? = m["owner_name"] { h.ownerName = s }
  if case .str(let s)? = m["owner_baoboo_id"] { h.ownerId = s }
  if case .obj(let k)? = m["kinds"] { for (a, v) in k { if case .str(let s) = v { h.kinds[BS(a)] = BS(s) } } }
  if case .obj(let k)? = m["chats"] { for (a, v) in k { if case .str(let s) = v { h.chats[BS(a)] = s } } }
  if case .arr(let a)? = m["lookalike"] { for v in a { if case .str(let s) = v { h.lookalike.append(BS(s)) } } }
  return h
}

enum KeyState { case none, unreadable, readable(Curve25519.Signing.PublicKey) }
protocol KeyStore {
  func state(_ dir: String) -> KeyState
  func signer(_ dir: String, create: Bool, expect: Curve25519.Signing.PublicKey?, preset: Curve25519.Signing.PrivateKey?) -> Curve25519.Signing.PrivateKey?
}
struct FileKeys: KeyStore {
  func state(_ dir: String) -> KeyState {
    if let k = loadKey(dir) { return .readable(k.publicKey) }
    return keyFilePresent(dir) ? .unreadable : .none
  }
  func signer(_ dir: String, create: Bool, expect: Curve25519.Signing.PublicKey?, preset: Curve25519.Signing.PrivateKey?) -> Curve25519.Signing.PrivateKey? {
    if let k = loadKey(dir) { return expect.map { $0.rawRepresentation == k.publicKey.rawRepresentation } ?? false ? k : nil }
    return create && expect == nil && !keyFilePresent(dir) ? createKey(dir, preset ?? Curve25519.Signing.PrivateKey()) : nil
  }
}
final class ThrowawayKeys: KeyStore {
  let stand = Curve25519.Signing.PrivateKey()
  let replaced: Bool
  let replacedFrom: Int
  private var calls = 0
  private(set) var used: Curve25519.Signing.PrivateKey?
  private(set) var created = false
  init(replaced: Bool = false, replacedFrom: Int = 0) { self.replaced = replaced; self.replacedFrom = replacedFrom }
  func state(_ dir: String) -> KeyState { FileKeys().state(dir) }
  private func inScratch(_ body: (String) -> Curve25519.Signing.PrivateKey?) -> Curve25519.Signing.PrivateKey? {
    var t = Array("/tmp/baoboo-approve-check.XXXXXX".utf8CString)
    guard let p = mkdtemp(&t) else { return nil }
    let scratch = String(cString: p)
    defer { try? FileManager.default.removeItem(atPath: scratch) }
    return body(scratch)
  }
  func signer(_ dir: String, create: Bool, expect: Curve25519.Signing.PublicKey?, preset: Curve25519.Signing.PrivateKey?) -> Curve25519.Signing.PrivateKey? {
    var k: Curve25519.Signing.PrivateKey? = nil
    calls += 1
    let replaced = self.replaced || (replacedFrom > 0 && calls >= replacedFrom)
    switch state(dir) {
    case .none:
      k = inScratch { scratch in
        let key = FileKeys().signer(scratch, create: create, expect: expect, preset: preset)
        created = key != nil && FileKeys().state(scratch).isReadable && FileManager.default.fileExists(atPath: (scratch as NSString).appendingPathComponent("approval.pub"))
        return key
      }
    case .unreadable: k = nil
    case .readable(let real):
      k = inScratch { scratch in
        guard createKey(scratch, replaced ? Curve25519.Signing.PrivateKey() : stand) != nil else { return nil }
        let mapped = expect.map { $0.rawRepresentation == real.rawRepresentation ? stand.publicKey : $0 }
        return FileKeys().signer(scratch, create: create, expect: mapped, preset: nil)
      }
    }
    used = k
    return k
  }
}
extension KeyState { var isReadable: Bool { if case .readable = self { return true }; return false } }

enum Decision { case allow(Int), notNow, timeout, callerGone }
var callerGone: () -> Bool = { false }
let ARM_MS = 1000
final class Gate {
  private(set) var decision: Decision?
  var unticked: [String] = []
  var now: () -> Date = { Date() }
  private(set) var shownAt = Date()
  var onDecided: (() -> Void)?
  func shown() { shownAt = now() }
  var armed: Bool { now().timeIntervalSince(shownAt) * 1000 >= Double(ARM_MS) }
  func allow() {
    guard armed else { return }
    settle(.allow(Int(now().timeIntervalSince(shownAt) * 1000)))
  }
  func notNow() { settle(.notNow) }
  func timeout() { settle(.timeout) }
  func gone() { settle(.callerGone) }
  private func settle(_ d: Decision) {
    guard decision == nil else { return }
    decision = d
    onDecided?()
  }
}
protocol Presenter { func present(_ window: Controller, _ gate: Gate, timeoutS: Double) }
struct ScreenPresenter: Presenter {
  func present(_ window: Controller, _ gate: Gate, timeoutS: Double) {
    let app = NSApplication.shared
    gate.onDecided = {
      app.stop(nil)
      if let e = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) { app.postEvent(e, atStart: true) }
    }
    window.panel.orderFrontRegardless()
    gate.shown()
    window.armAllow()
    DispatchQueue.main.asyncAfter(deadline: .now() + timeoutS) { gate.timeout() }
    let watch = DispatchSource.makeTimerSource(queue: .main)
    watch.schedule(deadline: .now() + 0.25, repeating: 0.25)
    watch.setEventHandler { if callerGone() { gate.gone() } }
    watch.resume()
    app.run()
    watch.cancel()
  }
}
final class StandInPresenter: Presenter {
  let answer: String
  private(set) var shown: Card?
  init(_ answer: String) { self.answer = answer }
  func present(_ window: Controller, _ gate: Gate, timeoutS: Double) {
    shown = window.card
    gate.shown()
    if sameBytes(answer, "allow_untick_first"), let f = window.card.ticks.first { gate.unticked = [f.id] }
    if sameBytes(answer, "not_now") { gate.notNow(); return }
    if sameBytes(answer, "timeout") { gate.timeout(); return }
    if sameBytes(answer, "allow_early") { gate.allow(); gate.timeout(); return }
    let t0 = gate.shownAt
    gate.now = { t0.addingTimeInterval(Double(ARM_MS) / 1000) }
    gate.allow()
  }
}
var lastUnticked: [String] = []
func decide(_ card: Card, timeoutS: Double, presenter: Presenter) -> Decision {
  NSApplication.shared.setActivationPolicy(.accessory)
  let gate = Gate()
  let window = Controller(card, gate)
  window.prepareToShow()
  presenter.present(window, gate, timeoutS: timeoutS)
  window.close()
  lastUnticked = gate.unticked
  return gate.decision ?? .timeout
}

struct Prepared { let card: Card; let prev: Doc?; let next: Doc; let nextText: String; let keyState: KeyState; let keyDir: String }
func readablePub(_ s: KeyState) -> Curve25519.Signing.PublicKey? { if case .readable(let p) = s { return p }; return nil }

func prepare(_ m: [String: J], describeOnly: Bool, keys: KeyStore) throws -> Prepared {
  let nextText = try str(m["next_doc"])
  let keyDir = describeOnly ? "" : try str(m["key_dir"])
  let keyState: KeyState = describeOnly ? .none : keys.state(keyDir)
  let pubKey = readablePub(keyState)
  var prev: Doc? = nil
  if describeOnly {
    if case .str(let p)? = m["prev_doc"] { prev = try parseDoc(p, withApprovers: true) }
  } else if case .obj(let pm)? = m["prev"] {
    let pdoc = try str(pm["doc"])
    let sig = try obj(pm["sig"]!, req: ["key_id", "alg", "sig"])
    guard let key = pubKey else { throw Bad(why: "no_key") }
    let pub = key.rawRepresentation
    let p = try parseDoc(pdoc, withApprovers: true)
    guard sameBytes(try str(sig["alg"]), "ed25519"), sameBytes(try str(sig["key_id"]), keyId(pub)),
          p.approvers.contains(where: { sameBytes($0.keyId, keyId(pub)) && sameBytes($0.pub, b64url(pub)) }),
          let sd = unb64url(try str(sig["sig"])), key.isValidSignature(sd, for: Data(("baoboo-grants/v1\n" + pdoc).utf8)) else { throw Bad(why: "prev_not_signed_by_this_key") }
    prev = p
  }
  if !describeOnly, prev == nil, case .unreadable = keyState { throw Bad(why: "key_unreadable") }
  let next = try parseDoc(nextText, withApprovers: prev != nil)
  if !describeOnly {
    if prev != nil && next.startOver { throw Bad(why: "start_over_in_successor") }
    if prev == nil && pubKey != nil && !next.startOver { throw Bad(why: "start_over_required") }
    if prev == nil && pubKey == nil && next.startOver { throw Bad(why: "start_over_without_key") }
  }
  if let p = prev {
    guard case .arr(let a)? = p.raw["approvers"], case .arr(let b)? = next.raw["approvers"], sameBytes(try canon(.arr(a)), try canon(.arr(b))) else { throw Bad(why: "approvers_changed") }
  }
  let (card, why) = describe(prev, next, hints(m["hints"]))
  guard let c = card else { throw Bad(why: why ?? "refused") }
  return Prepared(card: c, prev: prev, next: next, nextText: nextText, keyState: keyState, keyDir: keyDir)
}
func signGrant(_ p: Prepared, _ dwell: Int, _ nonce: String, _ keys: KeyStore, unticked: [String] = []) -> [String: Any] {
  let pub = readablePub(p.keyState)
  guard let k = keys.signer(p.keyDir, create: p.prev == nil && pub == nil, expect: pub, preset: nil) else { return denial(nonce) }
  var docText = p.nextText
  var base = p.next.raw
  if !unticked.isEmpty {
    guard unticked.allSatisfy({ u in p.card.ticks.contains(where: { sameBytes($0.id, u) }) }), case .arr(let rows)? = base["audiences"] else { return denial(nonce) }
    let kept = rows.filter { r in
      if case .obj(let o) = r, case .str(let id)? = o["audience_id"] { return !unticked.contains(where: { sameBytes($0, id) }) }
      return true
    }
    if kept.isEmpty { return denial(nonce) }
    base["audiences"] = .arr(kept)
    guard let t = try? canon(.obj(base)) else { return denial(nonce) }
    docText = t
  }
  if p.prev == nil {
    let kp = k.publicKey.rawRepresentation
    var m = base
    m["approvers"] = .arr([.obj(["key_id": .str(keyId(kp)), "alg": .str("ed25519"), "public_key": .str(b64url(kp)), "kind": .str("local_file"), "added_epoch": .int(p.next.epoch)])])
    guard let t = try? canon(.obj(m)) else { return denial(nonce) }
    docText = t
  }
  guard let sig = try? k.signature(for: Data(("baoboo-grants/v1\n" + docText).utf8)) else { return denial(nonce) }
  return allowAnswer(nonce, docText, dwell, k, sig)
}
func signRoster(_ keyDir: String, _ docText: String, _ dwell: Int, _ nonce: String, _ keys: KeyStore, _ pub: Curve25519.Signing.PublicKey?) -> [String: Any] {
  guard let k = keys.signer(keyDir, create: pub == nil, expect: pub, preset: nil),
        let sig = try? k.signature(for: Data((ROSTER_PREFIX + docText).utf8)) else { return denial(nonce) }
  return allowAnswer(nonce, docText, dwell, k, sig)
}
func signRepin(_ keyDir: String, _ dm: [String: J], _ dwell: Int, _ nonce: String, _ keys: KeyStore, _ pub: Curve25519.Signing.PublicKey?, _ fresh: Curve25519.Signing.PrivateKey?) -> [String: Any] {
  guard let k = keys.signer(keyDir, create: pub == nil, expect: pub, preset: fresh) else { return denial(nonce) }
  var d = dm
  d["public_key"] = .str(b64url(k.publicKey.rawRepresentation))
  guard let signed = try? canon(.obj(d)), let sig = try? k.signature(for: Data((REPIN_PREFIX + signed).utf8)) else { return denial(nonce) }
  return allowAnswer(nonce, signed, dwell, k, sig)
}

struct Outcome { var answer: [String: Any]; var op: String? = nil; var card: Card? = nil; var stage: String? = nil; var why: String? = nil }

struct CallerFacts { let exe: String; let argv: [String]; let envNames: [String] }
struct CallerPolicy {
  let ownTeam: String?
  let identity: (String) -> Bool
  let facts: () -> CallerFacts?
  let bundleSealed: (String, String) -> Bool
  let stillParent: () -> Bool
  func refusal() -> String? {
    guard let t = ownTeam else { return nil }
    guard identity(t) else { return "caller_identity" }
    guard let f = facts() else { return "caller_unreadable" }
    if let why = callerVerdict(f, team: t, bundleSealed: bundleSealed) { return why }
    return stillParent() ? nil : "caller_gone"
  }
}
let NODE_TAIL = "/Contents/MacOS/baoboo-node", SCRIPT_TAIL = "/Contents/Resources/sidecar/main.mjs"
func callerVerdict(_ f: CallerFacts, team: String, bundleSealed: (String, String) -> Bool) -> String? {
  guard f.exe.hasSuffix(NODE_TAIL), f.exe.utf8.count > NODE_TAIL.utf8.count else { return "caller_program" }
  let bundle = String(f.exe.dropLast(NODE_TAIL.count))
  guard bundle.hasSuffix(".app"), bundle.hasPrefix("/") else { return "caller_program" }
  var i = 1
  if f.argv.count > 1, sameBytes(f.argv[1], "--disable-sigusr1") { i = 2 }
  guard f.argv.count > i, !f.argv[i].hasPrefix("-") else { return "caller_arguments" }
  guard !f.envNames.contains(where: { $0.hasPrefix("NODE_") }) else { return "caller_environment" }
  guard sameBytes(f.argv[i], bundle + SCRIPT_TAIL) else { return "caller_script" }
  guard bundleSealed(bundle, team) else { return "caller_bundle" }
  return nil
}
func ownTeamId() -> String? {
  var me: SecCode?
  guard SecCodeCopySelf([], &me) == errSecSuccess, let me else { return nil }
  var st: SecStaticCode?
  guard SecCodeCopyStaticCode(me, [], &st) == errSecSuccess, let st else { return nil }
  var info: CFDictionary?
  guard SecCodeCopySigningInformation(st, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
    let d = info as? [String: Any], let t = d[kSecCodeInfoTeamIdentifier as String] as? String else { return nil }
  return t
}
func plainTeam(_ team: String) -> Bool {
  team.count == 10 && team.unicodeScalars.allSatisfy({ ($0.value >= 0x30 && $0.value <= 0x39) || ($0.value >= 0x41 && $0.value <= 0x5a) })
}
func requirement(_ text: String) -> SecRequirement? {
  var req: SecRequirement?
  return SecRequirementCreateWithString(text as CFString, [], &req) == errSecSuccess ? req : nil
}
func processIsAppNode(team: String, pid: pid_t) -> Bool {
  guard pid > 1, plainTeam(team) else { return false }
  var code: SecCode?
  let attrs = [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary
  guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code,
    let req = requirement("anchor apple generic and identifier \"com.heybaoboo.node\" and certificate leaf[subject.OU] = \"\(team)\"") else { return false }
  return SecCodeCheckValidity(code, [], req) == errSecSuccess
}
func bundleSealedBy(_ bundle: String, _ team: String) -> Bool {
  guard plainTeam(team) else { return false }
  var st: SecStaticCode?
  guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: bundle) as CFURL, [], &st) == errSecSuccess, let st,
    let req = requirement("anchor apple generic and certificate leaf[subject.OU] = \"\(team)\"") else { return false }
  return SecStaticCodeCheckValidity(st, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSStrictValidate), req) == errSecSuccess
}
func readCallerFacts(pid: pid_t) -> CallerFacts? {
  guard pid > 1 else { return nil }
  var pbuf = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
  guard proc_pidpath(pid, &pbuf, UInt32(pbuf.count)) > 0 else { return nil }
  let exe = String(cString: pbuf)
  var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
  var size = 0
  guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return nil }
  var data = [UInt8](repeating: 0, count: size)
  guard sysctl(&mib, 3, &data, &size, nil, 0) == 0, size > 4 else { return nil }
  let argc = Int(data.withUnsafeBytes { $0.load(as: Int32.self) })
  var i = 4
  while i < size && data[i] != 0 { i += 1 }
  while i < size && data[i] == 0 { i += 1 }
  var strs: [String] = []
  var start = i
  while i < size {
    if data[i] == 0 { strs.append(String(decoding: data[start..<i], as: UTF8.self)); start = i + 1 }
    i += 1
  }
  guard argc >= 1, argc <= strs.count else { return nil }
  let env = strs[argc...].filter { !$0.isEmpty }.map { s -> String in
    if let e = s.firstIndex(of: "=") { return String(s[..<e]) } else { return s }
  }
  return CallerFacts(exe: exe, argv: Array(strs[0..<argc]), envNames: env)
}
let parentAtStart = getppid()
let realCaller = CallerPolicy(
  ownTeam: ownTeamId(), identity: { processIsAppNode(team: $0, pid: parentAtStart) }, facts: { readCallerFacts(pid: parentAtStart) },
  bundleSealed: bundleSealedBy, stillParent: { getppid() == parentAtStart })
callerGone = { getppid() != parentAtStart }

func run(_ input: String?, presenter: Presenter, keys: KeyStore, allowCheck: Bool, caller: CallerPolicy) -> Outcome {
  guard let line = input else { return Outcome(answer: denial("")) }
  var nonce = ""
  if case .obj(let pm)? = try? parseJ(line), case .str(let n)? = pm["nonce"] { nonce = n }
  let m: [String: J], op: String
  do { m = try readRequest(line); op = try checkEnvelope(m) } catch let e as Bad { return Outcome(answer: denial(nonce), stage: "envelope", why: e.why) } catch {
    return Outcome(answer: denial(nonce), stage: "envelope", why: "error")
  }
  if sameBytes(op, "describe") {
    do { return Outcome(answer: ["ok": true, "card": cardJSON(try prepare(m, describeOnly: true, keys: keys).card)], op: op) } catch let e as Bad {
      return Outcome(answer: ["ok": false, "reason": e.why], op: op)
    } catch { return Outcome(answer: ["ok": false, "reason": "error"], op: op) }
  }
  if sameBytes(op, "public_key") {
    guard let k = readablePub(keys.state((try? str(m["key_dir"])) ?? "")) else { return Outcome(answer: ["public_key": NSNull()], op: op) }
    return Outcome(answer: ["public_key": b64url(k.rawRepresentation), "key_id": keyId(k.rawRepresentation)], op: op)
  }
  if sameBytes(op, "describe_roster") {
    do { return Outcome(answer: ["ok": true, "card": cardJSON(try describeRoster(try str(m["doc"])))], op: op) } catch let e as Bad {
      return Outcome(answer: ["ok": false, "reason": e.why], op: op)
    } catch { return Outcome(answer: ["ok": false, "reason": "error"], op: op) }
  }
  if sameBytes(op, "describe_repin") {
    var nk: Data? = nil
    if case .str(let kd)? = m["key_dir"], let p = readablePub(keys.state(kd)) { nk = p.rawRepresentation }
    do { return Outcome(answer: ["ok": true, "card": cardJSON(try describeRepin(try str(m["doc"]), newKey: nk))], op: op) } catch let e as Bad {
      return Outcome(answer: ["ok": false, "reason": e.why], op: op)
    } catch { return Outcome(answer: ["ok": false, "reason": "error"], op: op) }
  }
  if sameBytes(op, "describe_team") {
    do { return Outcome(answer: ["ok": true, "card": cardJSON(try describeTeamRequest(m))], op: op) } catch let e as Bad {
      return Outcome(answer: ["ok": false, "reason": e.why], op: op)
    } catch { return Outcome(answer: ["ok": false, "reason": "error"], op: op) }
  }
  if sameBytes(op, "check") { return Outcome(answer: allowCheck ? check(m) : ["ok": true, "op": op], op: op) }
  if let why = caller.refusal() { return Outcome(answer: ["nonce": nonce, "decision": "refused", "reason": why], stage: "caller", why: why) }
  let card: Card
  let sign: (Int) -> [String: Any]
  do {
    if sameBytes(op, "approve") {
      let p = try prepare(m, describeOnly: false, keys: keys)
      card = p.card
      sign = { dwell in signGrant(p, dwell, nonce, keys, unticked: lastUnticked) }
    } else if sameBytes(op, "team") {
      let (c, ms) = try prepareTeam(m, keys: keys)
      card = c
      sign = { dwell in signTeam(ms, dwell, nonce, keys) }
    } else if sameBytes(op, "repin") {
      let keyDir = try str(m["key_dir"]), docText = try str(m["doc"])
      let st = keys.state(keyDir)
      if case .unreadable = st { throw Bad(why: "key_unreadable") }
      let pub = readablePub(st)
      let fresh: Curve25519.Signing.PrivateKey? = pub == nil ? Curve25519.Signing.PrivateKey() : nil
      card = try describeRepin(docText, newKey: (pub ?? fresh!.publicKey).rawRepresentation)
      guard case .obj(let dm) = try parseJ(docText) else { throw Bad(why: "doc") }
      sign = { dwell in signRepin(keyDir, dm, dwell, nonce, keys, pub, fresh) }
    } else {
      let keyDir = try str(m["key_dir"]), docText = try str(m["doc"])
      let st = keys.state(keyDir)
      if case .unreadable = st { throw Bad(why: "key_unreadable") }
      card = try describeRoster(docText)
      sign = { dwell in signRoster(keyDir, docText, dwell, nonce, keys, readablePub(st)) }
    }
  } catch let e as Bad { return Outcome(answer: denial(nonce), op: op, stage: "prepare", why: e.why) } catch {
    return Outcome(answer: denial(nonce), op: op, stage: "prepare", why: "error")
  }
  let timeoutS: Double = { if case .int(let t)? = m["timeout_s"], t > 0, t <= 600 { return Double(t) }; return 600 }()
  if case .allow(let dwell) = decide(card, timeoutS: timeoutS, presenter: presenter), !callerGone() { return Outcome(answer: sign(dwell), op: op, card: card) }
  return Outcome(answer: denial(nonce), op: op, card: card)
}

func standInCaller(_ d: String) -> CallerPolicy? {
  let app = "/Applications/Baoboo.app", node = app + NODE_TAIL, script = app + SCRIPT_TAIL
  func p(identity: Bool = true, _ f: @escaping () -> CallerFacts?) -> CallerPolicy {
    CallerPolicy(ownTeam: "TESTTEAM01", identity: { _ in identity }, facts: f, bundleSealed: { b, t in sameBytes(b, app) && sameBytes(t, "TESTTEAM01") }, stillParent: { true })
  }
  let env = ["HOME", "PATH", "USER"]
  if sameBytes(d, "caller_other_team") { return p(identity: false) { CallerFacts(exe: node, argv: [node, script, "run"], envNames: env) } }
  if sameBytes(d, "caller_same_team") { return p { CallerFacts(exe: node, argv: [node, script, "run"], envNames: env) } }
  if sameBytes(d, "caller_eval") { return p { CallerFacts(exe: node, argv: [node, "-e", "require('child_process').spawn('helper')"], envNames: env) } }
  if sameBytes(d, "caller_node_env") { return p { CallerFacts(exe: node, argv: [node, script, "run"], envNames: env + ["NODE_OPTIONS"]) } }
  if sameBytes(d, "caller_other_script") { return p { CallerFacts(exe: node, argv: [node, "/tmp/x.mjs"], envNames: env) } }
  if sameBytes(d, "caller_measure") {
    return p { readCallerFacts(pid: getppid()).map { CallerFacts(exe: node, argv: $0.argv, envNames: $0.envNames) } }
  }
  return nil
}

func check(_ m: [String: J]) -> [String: Any] {
  guard case .str(let inner)? = m["line"] else { return ["ok": false, "stage": "envelope", "reason": "line"] }
  var answer = "allow"
  if case .str(let d)? = m["decision"] { answer = d }
  func once() -> [String: Any] {
    let keys = ThrowawayKeys(replaced: sameBytes(answer, "allow_key_replaced"), replacedFrom: sameBytes(answer, "allow_second_key_replaced") ? 2 : 0)
    let presenter = StandInPresenter(sameBytes(answer, "allow_key_replaced") || sameBytes(answer, "allow_second_key_replaced") ? "allow" : answer)
    var written = ""
    let caller = standInCaller(answer) ?? realCaller
    let o = entry(read: { inner }, write: { written = $0 }, presenter: presenter, keys: keys, allowCheck: false, caller: caller)
    var r: [String: Any] = ["test_public_key": b64url((keys.used ?? keys.stand).publicKey.rawRepresentation), "test_key_created": keys.created]
    if let d = written.data(using: .utf8), let a = try? JSONSerialization.jsonObject(with: d) { r["answer"] = a } else { r["answer"] = ["written": written] }
    if let c = o.card { r["ok"] = true; r["op"] = o.op ?? ""; r["card"] = cardJSON(c); r["presented"] = presenter.shown != nil }
    else if let st = o.stage { r["ok"] = false; r["stage"] = st; r["reason"] = o.why ?? "" }
    else { r["ok"] = true; r["op"] = o.op ?? "" }
    return r
  }
  var first = once()
  first["again"] = once()
  return first
}

func hex(_ s: String) -> NSColor {
  let v = UInt32(s.dropFirst(), radix: 16) ?? 0
  return NSColor(srgbRed: CGFloat((v >> 16) & 255) / 255, green: CGFloat((v >> 8) & 255) / 255, blue: CGFloat(v & 255) / 255, alpha: 1)
}
func dyn(_ light: String, _ dark: String) -> NSColor { NSColor(name: nil) { ap in ap.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? hex(dark) : hex(light) } }
let cText = dyn("#49484B", "#EEF4F0"), cText2 = dyn("#636266", "#AEB6B2"), cMintSoft = dyn("#DDEEE5", "#2A3A33")
let cMintDeep = dyn("#2A6A52", "#B6D9C8"), cPrimary = dyn("#2E7660", "#B6D9C8"), cOnPrimary = dyn("#FDFEFD", "#2E2D30")
func rounded(_ size: CGFloat, _ w: NSFont.Weight) -> NSFont {
  let b = NSFont.systemFont(ofSize: size, weight: w)
  if let d = b.fontDescriptor.withDesign(.rounded), let f = NSFont(descriptor: d, size: size) { return f }
  return b
}
func label(_ s: String, _ f: NSFont, _ c: NSColor, width: CGFloat) -> NSTextField {
  let t = NSTextField(wrappingLabelWithString: s)
  t.font = f; t.textColor = c; t.isSelectable = false; t.maximumNumberOfLines = 0; t.lineBreakMode = .byWordWrapping
  t.preferredMaxLayoutWidth = width; t.translatesAutoresizingMaskIntoConstraints = false
  t.widthAnchor.constraint(equalToConstant: width).isActive = true
  return t
}
final class Pill: NSButton {
  var fill: NSColor
  init(_ title: String, fill: NSColor, ink: NSColor) {
    self.fill = fill; super.init(frame: .zero)
    isBordered = false; wantsLayer = true; refusesFirstResponder = true; translatesAutoresizingMaskIntoConstraints = false
    attributedTitle = NSAttributedString(string: title, attributes: [.font: rounded(14, .heavy), .foregroundColor: ink])
    heightAnchor.constraint(equalToConstant: 36).isActive = true
    widthAnchor.constraint(greaterThanOrEqualToConstant: ceil(attributedTitle.size().width) + 40).isActive = true
    layer?.cornerRadius = 18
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
  override var canBecomeKey: Bool { false }
  override func keyDown(with event: NSEvent) { if [36, 76, 53].contains(event.keyCode) { onNotNow?() } }
  override func performKeyEquivalent(with event: NSEvent) -> Bool { false }
  override func cancelOperation(_ sender: Any?) { onNotNow?() }
}
final class Controller: NSObject {
  let card: Card; let gate: Gate; let panel: Panel
  private var tickBoxes: [(id: String, box: NSButton)] = []
  private var allowButton: Pill?
  func armAllow() {
    guard let b = allowButton else { return }
    b.isEnabled = false; b.alphaValue = 0.45
    DispatchQueue.main.asyncAfter(deadline: .now() + Double(ARM_MS) / 1000) { b.isEnabled = true; b.alphaValue = 1 }
  }
  init(_ card: Card, _ gate: Gate) {
    self.card = card; self.gate = gate
    panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 460, height: 400), styleMask: [.titled, .fullSizeContentView, .nonactivatingPanel], backing: .buffered, defer: false)
    super.init()
    panel.titleVisibility = .hidden; panel.titlebarAppearsTransparent = true; panel.level = .floating; panel.hidesOnDeactivate = false
    panel.isMovableByWindowBackground = true; panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]; panel.isReleasedWhenClosed = false
    for b in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] { panel.standardWindowButton(b)?.isHidden = true }
    panel.onNotNow = { [weak self] in self?.gate.notNow() }
    build()
  }
  func build() {
    let W: CGFloat = 412
    let title = label(card.title ?? "Baoboo", rounded(card.title == nil ? 12 : 17, .heavy), cMintDeep, width: W)
    let q = label(card.question, rounded(17, .heavy), cText, width: W)
    let list = NSStackView(); list.orientation = .vertical; list.alignment = .leading; list.spacing = 8
    list.translatesAutoresizingMaskIntoConstraints = false
    for r in card.rows { list.addArrangedSubview(label(r, rounded(13, .semibold), cText, width: W - 24)) }
    for t in card.ticks {
      let box = NSButton(checkboxWithTitle: t.label, target: nil, action: nil)
      box.state = .on; box.refusesFirstResponder = true; box.font = rounded(13, .semibold); box.lineBreakMode = .byTruncatingMiddle
      box.translatesAutoresizingMaskIntoConstraints = false; box.widthAnchor.constraint(lessThanOrEqualToConstant: W - 24).isActive = true
      tickBoxes.append((id: t.id, box: box)); list.addArrangedSubview(box)
    }
    let doc = FlippedView(); doc.translatesAutoresizingMaskIntoConstraints = false; doc.addSubview(list)
    NSLayoutConstraint.activate([list.leadingAnchor.constraint(equalTo: doc.leadingAnchor), list.trailingAnchor.constraint(equalTo: doc.trailingAnchor), list.topAnchor.constraint(equalTo: doc.topAnchor), list.bottomAnchor.constraint(equalTo: doc.bottomAnchor)])
    let scroll = NSScrollView(); scroll.translatesAutoresizingMaskIntoConstraints = false; scroll.drawsBackground = false
    scroll.hasVerticalScroller = true; scroll.autohidesScrollers = false; scroll.documentView = doc
    let box = NSView(); box.wantsLayer = true; box.translatesAutoresizingMaskIntoConstraints = false
    box.layer?.cornerRadius = 14; box.layer?.backgroundColor = cMintSoft.withAlphaComponent(0.55).cgColor
    box.addSubview(scroll)
    list.layoutSubtreeIfNeeded()
    let h = min(max(list.fittingSize.height, 40), 260)
    NSLayoutConstraint.activate([scroll.leadingAnchor.constraint(equalTo: box.leadingAnchor, constant: 12), scroll.trailingAnchor.constraint(equalTo: box.trailingAnchor, constant: -12), scroll.topAnchor.constraint(equalTo: box.topAnchor, constant: 10), scroll.bottomAnchor.constraint(equalTo: box.bottomAnchor, constant: -10), scroll.heightAnchor.constraint(equalToConstant: h), doc.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor), box.widthAnchor.constraint(equalToConstant: W)])
    let note = label(card.note, rounded(12, .semibold), cText2, width: W)
    let notNow = Pill("Not now", fill: cMintSoft, ink: cMintDeep); notNow.target = self; notNow.action = #selector(no)
    let allow = Pill(card.allow, fill: cPrimary, ink: cOnPrimary); allow.target = self; allow.action = #selector(yes); allowButton = allow
    let spacer = NSView(); spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
    let buttons = NSStackView(views: [spacer, notNow, allow]); buttons.orientation = .horizontal; buttons.spacing = 10
    buttons.translatesAutoresizingMaskIntoConstraints = false; buttons.widthAnchor.constraint(equalToConstant: W).isActive = true
    let root = NSStackView(views: [title, q, box, note, buttons]); root.orientation = .vertical; root.alignment = .leading; root.spacing = 12
    root.translatesAutoresizingMaskIntoConstraints = false
    let content = NSVisualEffectView(); content.material = .popover; content.state = .active; content.blendingMode = .behindWindow
    content.addSubview(root)
    NSLayoutConstraint.activate([root.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24), root.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24), root.topAnchor.constraint(equalTo: content.topAnchor, constant: 22), root.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -20)])
    panel.contentView = content
    content.layoutSubtreeIfNeeded()
    panel.setContentSize(NSSize(width: W + 48, height: min(root.fittingSize.height + 42, 720)))
  }
  @objc func no() { gate.notNow() }
  @objc func yes() {
    let off = tickBoxes.filter { $0.box.state != .on }.map { $0.id }
    if !tickBoxes.isEmpty && off.count == tickBoxes.count { gate.notNow(); return }
    gate.unticked = off
    gate.allow()
  }
  func prepareToShow() { panel.center() }
  func close() { panel.orderOut(nil) }
}

func entry(read: () -> String?, write: (String) -> Void, presenter: Presenter, keys: KeyStore, allowCheck: Bool, caller: CallerPolicy) -> Outcome {
  let o = run(read(), presenter: presenter, keys: keys, allowCheck: allowCheck, caller: caller)
  write(answerText(o.answer) + "\n")
  return o
}
_ = entry(read: { readLine(strippingNewline: true) }, write: { FileHandle.standardOutput.write($0.data(using: .utf8)!) }, presenter: ScreenPresenter(), keys: FileKeys(), allowCheck: true, caller: realCaller)
exit(0)
